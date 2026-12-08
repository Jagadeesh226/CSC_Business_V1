"""The owner's accuracy command, on synthetic FAKE cards only."""

import csv

import ocr_samples as s

from app import cli


def make_folder(tmp_path):
    (tmp_path / "asha-verma-pan.png").write_bytes(s.png(s.pan_card()))
    (tmp_path / "second-card.png").write_bytes(s.png(s.pan_card()))
    expected = tmp_path / "expected.csv"
    with expected.open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["file", "name", "father_name", "date_of_birth", "pan_number"])
        writer.writerow(
            [
                "asha-verma-pan.png",
                "Asha Verma",
                "Ramesh Verma",
                "14/08/1991",
                s.FAKE_PAN,
            ]
        )
        # Deliberately wrong expectations, and a missing file.
        writer.writerow(
            ["second-card.png", "Someone Else", "", "1991-08-14", s.FAKE_PAN]
        )
        writer.writerow(["missing.png", "X", "", "", ""])
    return expected


def test_accuracy_prints_counts_only(tmp_path, capsys):
    expected = make_folder(tmp_path)
    before = sorted(p.name for p in tmp_path.iterdir())

    code = cli.main(
        ["ocr-accuracy", str(tmp_path), "--type", "PAN", "--expected", str(expected)]
    )

    out = capsys.readouterr()
    assert code == 0
    text = out.out + out.err
    rows = {
        line.split()[0]: line.split()[1:]
        for line in text.splitlines()
        if line[:1].islower()
    }
    # field: shown, correct, rate, wrong, missed, extra, flagged, wrong+unflagged
    assert rows["name"][:2] == ["2", "1"]
    assert rows["pan_number"][:2] == ["2", "2"]
    assert rows["father_name"][:5] == ["1", "1", "100.0%", "0", "0"]
    assert rows["father_name"][5] == "1"  # read on a card the CSV left empty
    assert "2 document(s) read, 1 unreadable" in text
    for secret in (
        "Asha",
        "ASHA",
        "Verma",
        "VERMA",
        s.FAKE_PAN,
        "1991",
        "asha-verma-pan",
        "second-card",
        "missing.png",
    ):
        assert secret not in text
    # Writes nothing.
    assert sorted(p.name for p in tmp_path.iterdir()) == before


def test_accuracy_dry_run_reads_nothing(tmp_path, capsys, monkeypatch):
    expected = make_folder(tmp_path)
    from app.services.integration import ocr_local

    monkeypatch.setattr(ocr_local.LocalOcrProvider, "extract", None)
    code = cli.main(
        [
            "ocr-accuracy",
            str(tmp_path),
            "--type",
            "pan",
            "--expected",
            str(expected),
            "--dry-run",
        ]
    )
    out = capsys.readouterr().out
    assert code == 0
    assert "3 row(s) for PAN" in out
    assert "2 file(s) found, 1 missing" in out
    assert "Dry run" in out


def test_accuracy_rejects_a_bad_csv(tmp_path, capsys):
    bad = tmp_path / "expected.csv"
    bad.write_text("name,pan_number\nA,B\n")
    assert (
        cli.main(
            ["ocr-accuracy", str(tmp_path), "--type", "PAN", "--expected", str(bad)]
        )
        == 1
    )
    assert "file" in capsys.readouterr().err
