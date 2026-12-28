# Review: setting up the live server (Round 26)

27 December 2026. Branch `owner/round-26-live-server`.

## How it was tried

A new, empty Ubuntu 24.04 machine (a container with its own system start-up,
firewall, SSH and Docker) was set up with only the commands of
`docs/deploy/README.md`, and once more by GitHub on an x86-64 Ubuntu machine.
Made-up data only.

| Step | Result |
|---|---|
| `prepare` | 25 s; India time, firewall on (22, 80, 443), Docker running; a second run changes nothing |
| `keys-only` | refuses without a key or without "yes"; then the key works and passwords are refused |
| `settings` | refuses bad addresses and names; file readable by root only; never overwritten |
| `start` | refuses an address that leads nowhere, to another server, or has an IPv6 record; first start 3 min 32 s |
| `admin`, `status` | work |
| `sites` | both sites opened, **from the owner's own internet connection** |
| Loader on the empty site | 32 document types, 15 departments and panels, 79 services with documents and logos; the second run changes nothing |
| Compared with the trial | the same, except that a ration card is "sensitive" on the new site (as the catalogue says; the trial still has the old value) |
| Loader on the trial (dry run) | would change nothing |
| `backups`, then a restore | the state of the backup came back; the stored photo opens |
| `backups` with wrong storage keys | stops within seconds and says what to check |
| Restart of the machine | the site, firewall and nightly timer came back by themselves |

## Found and fixed while trying

- `keys-only` always said "nothing changed", even with a good key.
- The IPv6 check missed the record on a server that has no IPv6 itself.
- The old guide's 03:30 restart would have been 9 in the morning in India on a
  server that keeps London time.
- On a new site "Other document" came first in the lists of documents.

## Not tried

- A real rented server, a real domain and its Let's Encrypt certificate.
- The e-Challan and electricity sites **from a data centre**: they may refuse
  it. `setup.sh sites` answers this on the first day.
- Amazon S3 with real keys (the backup and restore used a local folder; the
  same scripts, another address).
