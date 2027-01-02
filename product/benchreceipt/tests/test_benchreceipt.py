from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from benchreceipt.cli import main
from benchreceipt.core import (
    BenchmarkSpec,
    ProductError,
    _manifest_input,
    _sha256_json,
    compare_reports,
    read_report,
    run_benchmark,
    verify_comparison,
    verify_report,
)

PYTHON = sys.executable
WRITE_STABLE = [
    PYTHON,
    "-c",
    "import pathlib; pathlib.Path('out.txt').write_text('stable\\n'); print('ok')",
]


def make_spec(tmp_path: Path, *, runs: int = 2, run_id: str = "r1", **kwargs) -> BenchmarkSpec:
    kwargs.setdefault("command", WRITE_STABLE)
    kwargs.setdefault("runs", runs)
    kwargs.setdefault("warmup_runs", 0)
    kwargs.setdefault("cwd", str(tmp_path))
    kwargs.setdefault("run_id", run_id)
    return BenchmarkSpec(**kwargs)


def test_run_and_verify(tmp_path: Path) -> None:
    (tmp_path / "in.txt").write_text("input\n")
    (tmp_path / "out.txt").write_text("")
    spec = make_spec(
        tmp_path,
        input_files={"in": "in.txt"},
        output_files={"out": "out.txt"},
    )
    report = run_benchmark(spec)
    assert report["verdict"] == "within_target"
    assert report["output_stable"] is True
    assert report["exit_codes"] == [0, 0]
    assert report["timed_out_runs"] == [False, False]
    assert verify_report(report)["ok"]

    path = tmp_path / "r.json"
    path.write_text(json.dumps(report), encoding="utf-8")
    assert verify_report(read_report(path))["ok"]


def test_tamper_timing_breaks_manifest(tmp_path: Path) -> None:
    report = run_benchmark(make_spec(tmp_path, runs=2))
    tampered = json.loads(json.dumps(report))
    tampered["timings_s"][0] += 1.0
    assert verify_report(tampered)["ok"] is False
    assert any(c["name"] == "manifest" for c in verify_report(tampered)["checks"])


def test_tamper_output_breaks_file_check(tmp_path: Path) -> None:
    (tmp_path / "out.txt").write_text("")
    report = run_benchmark(make_spec(tmp_path, runs=2, output_files={"out": "out.txt"}))
    assert verify_report(report)["ok"]
    (tmp_path / "out.txt").write_text("changed\n")
    result = verify_report(report)
    assert result["ok"] is False
    assert any(c["name"] == "output:out" for c in result["checks"])
    assert verify_report(report, check_files=False)["ok"]


def test_tamper_input_breaks_file_check(tmp_path: Path) -> None:
    (tmp_path / "in.txt").write_text("input\n")
    report = run_benchmark(make_spec(tmp_path, runs=2, input_files={"in": "in.txt"}))
    (tmp_path / "in.txt").write_text("changed\n")
    result = verify_report(report)
    assert result["ok"] is False
    assert any(c["name"] == "input:in" for c in result["checks"])


def test_invalid_exit_report_is_not_verified(tmp_path: Path) -> None:
    report = run_benchmark(
        make_spec(tmp_path, runs=2, command=[sys.executable, "-c", "import sys; sys.exit(3)"])
    )
    assert report["verdict"] == "invalid_exit"
    assert verify_report(report)["ok"] is False


def test_timeout_report_is_not_verified(tmp_path: Path) -> None:
    code = (
        "import pathlib, time\n"
        "p = pathlib.Path('state')\n"
        "n = int(p.read_text()) if p.exists() else 0\n"
        "p.write_text(str(n + 1))\n"
        "if n == 0:\n"
        "    time.sleep(0.5)\n"
    )
    report = run_benchmark(
        make_spec(
            tmp_path,
            runs=2,
            command=[PYTHON, "-c", code],
            timeout_s=0.1,
        )
    )
    assert report["verdict"] == "timeout"
    assert report["timed_out_runs"] == [True, False]
    assert report["exit_codes"][0] == -999
    assert verify_report(report)["ok"] is False


def test_all_runs_timeout_raises(tmp_path: Path) -> None:
    with pytest.raises(ProductError):
        run_benchmark(
            make_spec(
                tmp_path,
                runs=2,
                command=[PYTHON, "-c", "import time; time.sleep(0.5)"],
                timeout_s=0.1,
            )
        )


def test_overwrite_output_is_verified(tmp_path: Path) -> None:
    (tmp_path / "out.txt").write_text("")
    report = run_benchmark(
        make_spec(
            tmp_path,
            runs=3,
            command=[
                PYTHON,
                "-c",
                "import pathlib; pathlib.Path('out.txt').write_text('x')",
            ],
            output_files={"out": "out.txt"},
        )
    )
    assert report["output_stable"] is True
    assert verify_report(report)["ok"]


def test_growing_output_is_not_verified(tmp_path: Path) -> None:
    (tmp_path / "out.txt").write_text("")
    growing = run_benchmark(
        make_spec(
            tmp_path,
            runs=3,
            command=[
                PYTHON,
                "-c",
                "import pathlib; p=pathlib.Path('out.txt'); p.write_text(p.read_text()+'x')",
            ],
            output_files={"out": "out.txt"},
        )
    )
    assert growing["output_stable"] is False
    assert verify_report(growing)["ok"] is False


def test_comparison_verdicts(tmp_path: Path) -> None:
    base = run_benchmark(make_spec(tmp_path, runs=2, run_id="base"))
    reference = base["median_s"]
    for name, multiplier, expected in [
        ("fast", 0.5, "candidate_faster"),
        ("same", 1.0, "within_tolerance"),
        ("slow", 2.0, "candidate_slower"),
    ]:
        candidate_median = round(reference * multiplier, 6)
        candidate = json.loads(json.dumps(base))
        candidate["run_id"] = name
        candidate["timings_s"] = [candidate_median] * 2
        candidate["median_s"] = candidate_median
        candidate["min_s"] = candidate_median
        candidate["max_s"] = candidate_median
        candidate["stdev_s"] = 0.0
        candidate["manifest_sha256"] = _sha256_json(_manifest_input(candidate))
        result = compare_reports(base, candidate, tolerance_rel=0.1, check_files=False)
        assert result["verdict"] == expected, (name, result["verdict"])
        assert verify_comparison(result)["ok"]


def test_comparison_invalid_reports(tmp_path: Path) -> None:
    base = run_benchmark(make_spec(tmp_path, runs=2, run_id="base"))
    bad = json.loads(json.dumps(base))
    bad["timings_s"][0] += 1.0
    result = compare_reports(base, bad, check_files=False)
    assert result["verdict"] == "invalid_reports"
    assert verify_comparison(result)["ok"] is False


def test_source_link_detects_tampered_source(tmp_path: Path) -> None:
    base = run_benchmark(make_spec(tmp_path, runs=2, run_id="base"))
    candidate = run_benchmark(make_spec(tmp_path, runs=2, run_id="cand"))
    base_path = tmp_path / "base.json"
    candidate_path = tmp_path / "cand.json"
    base_path.write_text(json.dumps(base), encoding="utf-8")
    candidate_path.write_text(json.dumps(candidate), encoding="utf-8")
    comparison = compare_reports(
        base,
        candidate,
        check_files=False,
        baseline_report=str(base_path),
        candidate_report=str(candidate_path),
    )
    assert verify_comparison(comparison)["ok"]
    base_path.write_text(json.dumps({**base, "median_s": base["median_s"] + 1.0}), encoding="utf-8")
    assert verify_comparison(comparison)["ok"] is False
    assert any(c["name"] == "baseline_report_link" for c in verify_comparison(comparison)["checks"])


def _cli(*argv: str) -> int:
    return main(list(argv))


def test_cli_run_verify_gate(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    report_path = tmp_path / "r.json"
    rc = _cli(
        "run",
        "--runs",
        "2",
        "--warmup-runs",
        "0",
        "--output-json",
        str(report_path),
        "--",
        PYTHON,
        "-c",
        "print('ok')",
    )
    assert rc == 0
    assert report_path.exists()
    assert _cli("verify", str(report_path)) == 0
    assert _cli("verify", str(report_path)) == 0


def test_cli_gate_exit_codes(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    base = run_benchmark(make_spec(tmp_path, runs=2, run_id="base"))
    base["timings_s"] = [1.0, 1.0]
    base["median_s"] = 1.0
    base["min_s"] = 1.0
    base["max_s"] = 1.0
    base["stdev_s"] = 0.0
    base["manifest_sha256"] = _sha256_json(_manifest_input(base))
    base_path = tmp_path / "base.json"
    base_path.write_text(json.dumps(base), encoding="utf-8")
    slow = json.loads(json.dumps(base))
    slow["run_id"] = "slow"
    slow["timings_s"] = [2.0, 2.0]
    slow["median_s"] = 2.0
    slow["min_s"] = 2.0
    slow["max_s"] = 2.0
    slow["stdev_s"] = 0.0
    slow["manifest_sha256"] = _sha256_json(_manifest_input(slow))
    slow_path = tmp_path / "slow.json"
    slow_path.write_text(json.dumps(slow), encoding="utf-8")

    assert _cli("gate", str(base_path), str(slow_path), "--max-regression", "0.1") == 3
    assert _cli("gate", str(base_path), str(slow_path), "--max-regression", "1.1") == 0
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({**base, "median_s": 3.0}), encoding="utf-8")
    assert _cli("gate", str(base_path), str(bad)) == 2


def test_cli_bad_command(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert _cli("run", "--runs", "1", "--warmup-runs", "0", "--", "definitely-not-a-command") == 2


def test_demo(tmp_path: Path) -> None:
    from benchreceipt.demo import run_demo

    out = tmp_path / "demo"
    assert run_demo(out, fmt="both") == 0
    for name in ("baseline.json", "candidate.json", "comparison.json", "demo_report.json"):
        assert (out / name).exists()
    baseline = read_report(out / "baseline.json")
    candidate = read_report(out / "candidate.json")
    comparison = read_report(out / "comparison.json")
    assert verify_report(baseline)["ok"]
    assert verify_report(candidate)["ok"]
    assert verify_comparison(comparison)["ok"]


def test_validation_errors(tmp_path: Path) -> None:
    with pytest.raises(ProductError):
        run_benchmark(make_spec(tmp_path, runs=0))
    with pytest.raises(ProductError):
        run_benchmark(make_spec(tmp_path, input_files={"in": "missing.txt"}))
    with pytest.raises(ProductError):
        run_benchmark(
            make_spec(
                tmp_path,
                output_files={"out": "missing-dir/out.txt"},
            )
        )
    with pytest.raises(ProductError):
        run_benchmark(make_spec(tmp_path, command=[]))