"""Running the tests in groups at the same time (GitHub, .github/workflows/ci.yml).

``TEST_GROUP=2/3 pytest`` runs the second of three groups. Every test is in
exactly one group, so the groups together are all the tests. Each group needs
a database of its own. Without ``TEST_GROUP`` everything runs, as always.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest


def parse(value: str) -> tuple[int, int]:
    """'2/3' -> (2, 3). Anything else stops the run: a typo must never look
    like tests that passed."""
    number, _, count = value.partition("/")
    if number.isdecimal() and count.isdecimal() and 1 <= int(number) <= int(count):
        return int(number), int(count)
    raise pytest.UsageError(f"TEST_GROUP must look like 2/3, not {value!r}.")


def members(names: list[str], group: int, groups: int) -> set[str]:
    """The names in this group: every ``groups``-th of the sorted names, so
    slow tests that belong together are spread out, and the order in which
    they were collected does not matter."""
    return set(sorted(names)[group - 1 :: groups])


@pytest.mark.parametrize("groups", [1, 2, 3, 7])
@pytest.mark.parametrize("count", [0, 1, 2, 10, 2905])
def test_every_test_is_in_exactly_one_group(groups, count):
    names = [f"tests/test_x.py::test_{i}" for i in range(count)]
    parts = [members(names, g, groups) for g in range(1, groups + 1)]
    assert set().union(*parts) == set(names)
    assert sum(len(part) for part in parts) == count
    assert max(map(len, parts)) - min(map(len, parts)) <= 1


def test_the_order_of_collection_does_not_matter():
    names = [f"test_{i}" for i in range(20)]
    assert members(names, 2, 3) == members(names[::-1], 2, 3)


def test_the_group_asked_for():
    assert parse("1/1") == (1, 1)
    assert parse("2/3") == (2, 3)


@pytest.mark.parametrize(
    "value", ["", "2", "0/3", "4/3", "a/b", "1/0", "-1/3", "2/3/4"]
)
def test_a_wrong_group_stops_the_run(value):
    with pytest.raises(pytest.UsageError):
        parse(value)


def test_every_test_has_the_same_name_in_every_run():
    """The groups are chosen by name, each in a run of its own: a test with
    another name every time (made from random bytes, or from a set, whose
    order changes) could be in no group. Give such a parameter an id."""
    runs = [
        subprocess.Popen(
            [sys.executable, "-m", "pytest", "--collect-only", "-q", "--no-header"]
            + ["-p", "no:cacheprovider"],
            cwd=Path(__file__).resolve().parents[1],
            env={k: v for k, v in os.environ.items() if k != "TEST_GROUP"}
            | {"PYTHONHASHSEED": seed},
            stdout=subprocess.PIPE,
            text=True,
        )
        for seed in ("1", "77")
    ]
    first, second = (
        {line for line in run.communicate(timeout=120)[0].splitlines() if "::" in line}
        for run in runs
    )
    assert [run.returncode for run in runs] == [0, 0]
    assert len(first) > 1000
    assert sorted(first ^ second) == []
