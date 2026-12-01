"""Backend management commands.

Create the first admin (there is no way to sign in before one exists):

    uv run python -m app.cli create-admin --name "Owner" --email owner@example.com

The password is asked for, or read from an environment variable named with
--password-env (for automated set-ups; never put it on the command line).

End a sign-in lockout when no admin can sign in to do it from the Users
screen (an email, a network address, or both):

    uv run python -m app.cli unlock-login --email owner@example.com
    uv run python -m app.cli unlock-login --address 203.0.113.7

The password is prompted for and never echoed or passed on the command line.
"""

import argparse
import getpass
import os
import sys

from pydantic import EmailStr, TypeAdapter, ValidationError

from app.db.session import SessionLocal, get_engine
from app.schemas.user import Password, UserName
from app.services import user_service
from app.services.errors import ServiceError


def _create_admin(args: argparse.Namespace) -> int:
    try:
        name = TypeAdapter(UserName).validate_python(args.name)
        # Same email rules as the API, so the admin can actually sign in.
        email = str(TypeAdapter(EmailStr).validate_python(args.email.strip()))
        if args.password_env:
            # For automated set-ups (the browser tests, a server install):
            # the password comes from an environment variable, never from
            # the command line, where other users of the machine can see it.
            password = os.environ.get(args.password_env, "")
            if not password:
                print(f"{args.password_env} is not set.", file=sys.stderr)
                return 1
        else:
            password = getpass.getpass("Password (10-128 characters): ")
            if password != getpass.getpass("Repeat password: "):
                print("Passwords do not match.", file=sys.stderr)
                return 1
        TypeAdapter(Password).validate_python(password)
    except ValidationError as exc:
        print(f"Invalid input: {exc.errors()[0]['msg']}", file=sys.stderr)
        return 1

    with SessionLocal(bind=get_engine()) as db:
        try:
            user = user_service.create_admin(
                db, name=name, email=email, password=password
            )
            # Read while the session is open: commit expires the attributes.
            user_id, user_email = user.id, user.email
        except ServiceError as exc:
            print(exc.detail, file=sys.stderr)
            return 1
    print(f"Created admin user id={user_id} ({user_email}).")
    return 0


def _unlock_login(args: argparse.Namespace) -> int:
    from app.services import audit_service, login_guard

    if not args.email and not args.address:
        print("Give --email, --address or both.", file=sys.stderr)
        return 1
    address = None
    if args.address:
        address = login_guard.address_key(args.address)
        if address is None:
            print("Invalid input: --address is not an IP address.", file=sys.stderr)
            return 1
    with SessionLocal(bind=get_engine()) as db:
        cleared = 0
        if args.email:
            cleared += login_guard.clear_email(db, login_guard.email_key(args.email))
        if address:
            cleared += login_guard.clear_address(db, address)
        audit_service.record(
            db,
            action="login_unlocked",
            entity_type="system",
            entity_id=None,
            user_id=None,
            details={
                "via": "cli",
                "email": bool(args.email),
                "address": address,
                "failures_cleared": cleared,
            },
        )
        db.commit()
    print(f"Cleared {cleared} failed sign-in(s).")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create-admin", help="Create an admin user")
    create.add_argument("--name", required=True)
    create.add_argument("--email", required=True)
    create.add_argument(
        "--password-env",
        metavar="NAME",
        help="read the password from this environment variable instead of asking",
    )
    commands.add_parser(
        "generate-storage-key",
        help="Print a new DOCUMENT_ENCRYPTION_KEY (store it in your secrets)",
    )
    unlock = commands.add_parser(
        "unlock-login", help="End a sign-in lockout on an email or address"
    )
    unlock.add_argument("--email")
    unlock.add_argument("--address")
    args = parser.parse_args(argv)
    if args.command == "unlock-login":
        return _unlock_login(args)
    if args.command == "generate-storage-key":
        from app.core.storage import generate_key

        print(generate_key())
        return 0
    return _create_admin(args)


if __name__ == "__main__":
    raise SystemExit(main())
