"""BenchReceipt: evidence and verification for benchmark runs.

The product executes a command repeatedly, records timings and hashes, commits
the evidence to a manifest, and verifies that the manifest and recorded
evidence still match. It can compare two reports with a relative tolerance.
It does not tune or optimize the workload, and it does not guarantee
reproduction on another machine.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform as platform_mod
import statistics
import subprocess
import time
import uuid
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

from .constants import (
    COMPARISON_SCHEMA,
    LIMITS,
    PRODUCT_NAME,
    SCHEMA,
    VERSION,
)


class ProductError(ValueError):
    """Invalid benchmark specification, report, or output path."""


@dataclass
class BenchmarkSpec:
    command: list[str]
    runs: int = 5
    warmup_runs: int = 1
    timeout_s: float = 60.0
    target_ms: float | None = None
    cwd: str | None = None
    env: dict[str, str] = field(default_factory=dict)
    input_files: dict[str, str] = field(default_factory=dict)
    output_files: dict[str, str] = field(default_factory=dict)
    run_id: str | None = None
    note: str | None = None
    created_utc: str | None = None


def _utcnow() -> str:
    return (
        datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def _sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _sha256_json(value: Any) -> str:
    payload = json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _file_hash(path: str | os.PathLike[str]) -> str | None:
    try:
        data = Path(path).read_bytes()
    except FileNotFoundError:
        return None
    except OSError:
        return None
    return _sha256_bytes(data)


def _resolve_path(path: str, cwd: str | None) -> Path:
    p = Path(path)
    return p if p.is_absolute() else Path(cwd or ".") / p


def _parse_env(items: Sequence[str] | None) -> dict[str, str]:
    env: dict[str, str] = {}
    for item in items or []:
        if "=" not in item:
            raise ProductError(f"--env expects KEY=VALUE, got {item!r}")
        key, value = item.split("=", 1)
        if not key:
            raise ProductError("--env contains an empty key")
        env[key] = value
    return env


def _label(path: str, used: set[str]) -> str:
    base = Path(path).name or path
    label = base
    index = 2
    while label in used:
        label = f"{base}.{index}"
        index += 1
    used.add(label)
    return label


def _validate_spec(spec: BenchmarkSpec) -> BenchmarkSpec:
    if not isinstance(spec, BenchmarkSpec):
        raise ProductError("spec must be a BenchmarkSpec")
    if not isinstance(spec.command, list) or not spec.command:
        raise ProductError("command must be a non-empty list")
    if not all(isinstance(part, str) and part for part in spec.command):
        raise ProductError("command entries must be non-empty strings")
    if not isinstance(spec.runs, int) or isinstance(spec.runs, bool) or spec.runs < 1:
        raise ProductError("runs must be a positive integer")
    if (
        not isinstance(spec.warmup_runs, int)
        or isinstance(spec.warmup_runs, bool)
        or spec.warmup_runs < 0
    ):
        raise ProductError("warmup_runs must be a non-negative integer")
    if not _is_number(spec.timeout_s) or spec.timeout_s <= 0:
        raise ProductError("timeout_s must be a positive number")
    if spec.target_ms is not None and (
        not _is_number(spec.target_ms) or spec.target_ms <= 0
    ):
        raise ProductError("target_ms must be a positive number or null")
    if spec.cwd is not None:
        if not isinstance(spec.cwd, str):
            raise ProductError("cwd must be a string or null")
        if not Path(spec.cwd).is_dir():
            raise ProductError(f"cwd is not a directory: {spec.cwd}")
    if not isinstance(spec.env, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in spec.env.items()
    ):
        raise ProductError("env must be a mapping of strings")
    if not isinstance(spec.input_files, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in spec.input_files.items()
    ):
        raise ProductError("input_files must be a mapping of label to path")
    if not isinstance(spec.output_files, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in spec.output_files.items()
    ):
        raise ProductError("output_files must be a mapping of label to path")
    for label, path in spec.input_files.items():
        if not Path(_resolve_path(path, spec.cwd)).is_file():
            raise ProductError(f"input file not found: {label}:{path}")
    for label, path in spec.output_files.items():
        # Outputs may not exist yet; if a parent exists, that is enough.
        resolved = _resolve_path(path, spec.cwd)
        if resolved.exists() and resolved.is_dir():
            raise ProductError(f"output path is a directory: {label}:{path}")
        parent = resolved.parent
        if not parent.is_dir():
            raise ProductError(f"output parent directory not found: {label}:{path}")
    if spec.run_id is not None and (
        not isinstance(spec.run_id, str) or not spec.run_id.strip()
    ):
        raise ProductError("run_id must be a non-empty string")
    if spec.note is not None and not isinstance(spec.note, str):
        raise ProductError("note must be a string")
    if spec.created_utc is not None and not isinstance(spec.created_utc, str):
        raise ProductError("created_utc must be a string")
    return spec


def _execute_once(
    spec: BenchmarkSpec, env: dict[str, str]
) -> tuple[int, float, bytes, bytes, bool]:
    start = time.perf_counter()
    try:
        proc = subprocess.run(
            spec.command,
            cwd=spec.cwd,
            env=env,
            capture_output=True,
            timeout=spec.timeout_s,
        )
        return proc.returncode, time.perf_counter() - start, proc.stdout, proc.stderr, False
    except subprocess.TimeoutExpired:
        return -999, time.perf_counter() - start, b"", b"timeout", True
    except FileNotFoundError as exc:
        raise ProductError(f"command not found: {spec.command[0]}") from exc
    except OSError as exc:
        raise ProductError(f"failed to run benchmark: {exc}") from exc


def _manifest_input(report: dict[str, Any]) -> dict[str, Any]:
    return {
        "run_id": report.get("run_id"),
        "created_utc": report.get("created_utc"),
        "finished_utc": report.get("finished_utc"),
        "command": report.get("command"),
        "cwd": report.get("cwd"),
        "environment": report.get("environment"),
        "env": report.get("env"),
        "input_files": report.get("input_files"),
        "input_hashes": report.get("input_hashes"),
        "output_files": report.get("output_files"),
        "output_hashes": report.get("output_hashes"),
        "timed_out_runs": report.get("timed_out_runs"),
        "warmup_runs": report.get("warmup_runs"),
        "runs": report.get("runs"),
        "timings_s": report.get("timings_s"),
        "median_s": report.get("median_s"),
        "min_s": report.get("min_s"),
        "max_s": report.get("max_s"),
        "stdev_s": report.get("stdev_s"),
        "exit_codes": report.get("exit_codes"),
        "stdout_sha256": report.get("stdout_sha256"),
        "stderr_sha256": report.get("stderr_sha256"),
        "output_stable": report.get("output_stable"),
        "target_ms": report.get("target_ms"),
        "verdict": report.get("verdict"),
        "note": report.get("note"),
    }


def run_benchmark(spec: BenchmarkSpec) -> dict[str, Any]:
    """Execute the benchmark and return a verified-structure report."""
    spec = _validate_spec(spec)
    if spec.cwd is not None:
        spec = replace(spec, cwd=str(Path(spec.cwd).resolve()))
    env = os.environ.copy()
    env.update(spec.env)

    input_hashes = {
        label: _file_hash(_resolve_path(path, spec.cwd))
        for label, path in spec.input_files.items()
    }
    if any(value is None for value in input_hashes.values()):
        raise ProductError("could not hash one or more input files")

    for _ in range(spec.warmup_runs):
        returncode, _elapsed, _out, _err, timed_out = _execute_once(spec, env)
        if timed_out or returncode != 0:
            raise ProductError(
                f"warmup run failed (exit {returncode}, timeout={timed_out})"
            )

    timings: list[float] = []
    exit_codes: list[int] = []
    timed_out: list[bool] = []
    output_series: dict[str, list[str | None]] = {
        label: [] for label in spec.output_files
    }
    last_out = b""
    last_err = b""

    for _ in range(spec.runs):
        returncode, elapsed, out, err, timed = _execute_once(spec, env)
        timings.append(elapsed)
        exit_codes.append(returncode)
        timed_out.append(timed)
        last_out, last_err = out, err
        for label, path in spec.output_files.items():
            output_series[label].append(
                _file_hash(_resolve_path(path, spec.cwd))
            )

    if all(timed_out):
        raise ProductError("all benchmark runs timed out")

    timings_rounded = [round(value, 6) for value in timings]
    median = round(statistics.median(timings_rounded), 6)
    stdev = (
        round(statistics.stdev(timings_rounded), 6) if len(timings_rounded) > 1 else 0.0
    )
    if any(timed_out):
        verdict = "timeout"
    elif any(code != 0 for code in exit_codes):
        verdict = "invalid_exit"
    elif spec.target_ms is not None and median * 1000.0 > spec.target_ms:
        verdict = "above_target"
    else:
        verdict = "within_target"

    output_hashes = {
        label: series[-1] if series else None for label, series in output_series.items()
    }
    output_stable = all(len(set(series)) <= 1 for series in output_series.values())

    report: dict[str, Any] = {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "run_id": spec.run_id or uuid.uuid4().hex[:12],
        "created_utc": spec.created_utc or _utcnow(),
        "finished_utc": _utcnow(),
        "command": list(spec.command),
        "cwd": spec.cwd,
        "environment": {
            "python_version": platform_mod.python_version(),
            "platform": platform_mod.platform(),
            "cpu_count": os.cpu_count(),
        },
        "env": dict(spec.env),
        "input_files": dict(spec.input_files),
        "input_hashes": input_hashes,
        "output_files": dict(spec.output_files),
        "output_hashes": output_hashes,
        "warmup_runs": spec.warmup_runs,
        "runs": spec.runs,
        "timings_s": timings_rounded,
        "median_s": median,
        "min_s": round(min(timings_rounded), 6),
        "max_s": round(max(timings_rounded), 6),
        "stdev_s": stdev,
        "exit_codes": exit_codes,
        "timed_out_runs": timed_out,
        "stdout_sha256": _sha256_bytes(last_out),
        "stderr_sha256": _sha256_bytes(last_err),
        "output_stable": output_stable,
        "target_ms": spec.target_ms,
        "verdict": verdict,
        "note": spec.note,
        "limits": list(LIMITS),
        "scope": (
            "Recorded benchmark evidence. BenchReceipt ran the command and "
            "committed the evidence; it did not tune or optimize it."
        ),
    }
    report["manifest_sha256"] = _sha256_json(_manifest_input(report))
    return report


def _manifest_from_report(report: dict[str, Any]) -> str:
    return _sha256_json(_manifest_input(report))


def verify_report(
    report: dict[str, Any], *, check_files: bool = True
) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []

    def check(name: str, ok: bool, detail: str = "") -> bool:
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
        return bool(ok)

    if not isinstance(report, dict):
        return {
            "ok": False,
            "checks": [{"name": "schema", "ok": False, "detail": "report is not an object"}],
        }

    check("schema", report.get("schema") == SCHEMA, f"schema={report.get('schema')!r}")
    check("product", report.get("product") == PRODUCT_NAME, f"product={report.get('product')!r}")
    check(
        "run_id",
        isinstance(report.get("run_id"), str) and bool(report.get("run_id")),
        "run_id is a non-empty string",
    )

    manifest_ok = False
    try:
        manifest_ok = _manifest_from_report(report) == report.get("manifest_sha256")
    except (TypeError, ValueError) as exc:
        manifest_ok = False
        checks.append({"name": "manifest", "ok": False, "detail": str(exc)})
    if manifest_ok:
        checks.append({"name": "manifest", "ok": True, "detail": "manifest matches evidence"})
    else:
        checks.append({"name": "manifest", "ok": False, "detail": "manifest does not match evidence"})

    command = report.get("command")
    check(
        "command",
        isinstance(command, list)
        and bool(command)
        and all(isinstance(part, str) and bool(part) for part in command),
        "command is a non-empty list of non-empty strings",
    )

    runs = report.get("runs")
    timings = report.get("timings_s")
    exit_codes = report.get("exit_codes")
    counts_ok = (
        isinstance(runs, int)
        and not isinstance(runs, bool)
        and runs >= 1
        and isinstance(timings, list)
        and isinstance(exit_codes, list)
        and len(timings) == runs
        and len(exit_codes) == runs
        and isinstance(report.get("timed_out_runs"), list)
        and len(report["timed_out_runs"]) == runs
    )
    check("runs", counts_ok, "runs is a positive integer equal to the timing/exit counts")

    if counts_ok:
        check(
            "timing_values",
            all(_is_number(value) and value >= 0 for value in timings),
            "timings are non-negative numbers",
        )
        check(
            "exit_codes",
            all(isinstance(code, int) and not isinstance(code, bool) for code in exit_codes),
            "exit codes are integers",
        )
        if all(_is_number(value) and value >= 0 for value in timings):
            median = round(statistics.median(timings), 6)
            stdev = round(statistics.stdev(timings), 6) if len(timings) > 1 else 0.0
            check(
                "median_consistent",
                median == report.get("median_s"),
                f"median_s is statistics.median(timings_s) ({median})",
            )
            check(
                "min_max_consistent",
                report.get("min_s") == round(min(timings), 6)
                and report.get("max_s") == round(max(timings), 6),
                "min_s/max_s match the timing range",
            )
            check(
                "stdev_consistent",
                report.get("stdev_s") == stdev,
                f"stdev_s matches the timing distribution ({stdev})",
            )

    verdict = report.get("verdict")
    target_ms = report.get("target_ms")
    if verdict in ("within_target", "above_target"):
        if target_ms is None:
            expected = "within_target"
        else:
            median = round(statistics.median(timings), 6) if counts_ok else None
            expected = (
                "above_target"
                if median is not None and median * 1000.0 > target_ms
                else "within_target"
            )
        check(
            "verdict_consistent",
            verdict == expected,
            f"verdict matches target_ms={target_ms}",
        )
    else:
        check(
            "verdict_consistent",
            verdict in ("invalid_exit", "timeout"),
            f"verdict is {verdict!r}",
        )

    timed_out_runs = report.get("timed_out_runs")
    if not isinstance(timed_out_runs, list):
        timed_out_runs = []
    if counts_ok:
        check(
            "timed_out_values",
            all(isinstance(value, bool) for value in timed_out_runs),
            "timed_out_runs is a list of booleans",
        )
        if verdict == "timeout":
            check(
                "verdict_timeout_consistent",
                any(timed_out_runs),
                "verdict timeout requires at least one timed-out run",
            )
        elif verdict == "invalid_exit":
            check(
                "verdict_invalid_exit_consistent",
                any(code != 0 for code in exit_codes),
                "verdict invalid_exit requires a non-zero exit code",
            )
        else:
            check(
                "verdict_known",
                verdict in ("within_target", "above_target"),
                f"verdict is one of the performance verdicts ({verdict!r})",
            )
            check(
                "verdict_exit_zero_consistent",
                all(code == 0 for code in exit_codes),
                "performance verdicts require all exit codes to be zero",
            )

    check(
        "exit_codes_zero",
        isinstance(exit_codes, list) and all(code == 0 for code in exit_codes),
        "all benchmark exit codes are zero",
    )
    check(
        "output_stable",
        report.get("output_stable") is True,
        "output hashes are stable across runs",
    )

    target_ok = target_ms is None or (
        _is_number(target_ms) and target_ms > 0
    )
    check("target_ms", target_ok, "target_ms is positive or null")

    if check_files:
        inputs = report.get("input_files") or {}
        input_hashes_report = report.get("input_hashes") or {}
        inputs_ok = True
        for label, path in inputs.items():
            resolved = _resolve_path(str(path), report.get("cwd"))
            actual = _file_hash(resolved)
            if actual != input_hashes_report.get(label):
                inputs_ok = False
                checks.append(
                    {
                        "name": f"input:{label}",
                        "ok": False,
                        "detail": f"input hash mismatch for {path}",
                    }
                )
        if inputs_ok:
            checks.append({"name": "inputs_match", "ok": True, "detail": "input hashes match files"})
        outputs = report.get("output_files") or {}
        output_hashes_report = report.get("output_hashes") or {}
        outputs_ok = True
        for label, path in outputs.items():
            resolved = _resolve_path(str(path), report.get("cwd"))
            actual = _file_hash(resolved)
            if actual != output_hashes_report.get(label):
                outputs_ok = False
                checks.append(
                    {
                        "name": f"output:{label}",
                        "ok": False,
                        "detail": f"output hash mismatch for {path}",
                    }
                )
        if outputs_ok:
            checks.append(
                {"name": "outputs_match", "ok": True, "detail": "output hashes match files"}
            )

    return {"ok": all(item["ok"] for item in checks), "checks": checks}


def _comparison_manifest(result: dict[str, Any]) -> dict[str, Any]:
    return {
        "created_utc": result.get("created_utc"),
        "baseline_run_id": result.get("baseline_run_id"),
        "candidate_run_id": result.get("candidate_run_id"),
        "baseline_manifest_sha256": result.get("baseline_manifest_sha256"),
        "candidate_manifest_sha256": result.get("candidate_manifest_sha256"),
        "baseline_report": result.get("baseline_report"),
        "candidate_report": result.get("candidate_report"),
        "baseline_median_s": result.get("baseline_median_s"),
        "candidate_median_s": result.get("candidate_median_s"),
        "ratio_candidate_over_baseline": result.get("ratio_candidate_over_baseline"),
        "tolerance_rel": result.get("tolerance_rel"),
        "verdict": result.get("verdict"),
    }


def compare_reports(
    baseline: dict[str, Any],
    candidate: dict[str, Any],
    *,
    tolerance_rel: float = 0.10,
    check_files: bool = True,
    baseline_report: str | None = None,
    candidate_report: str | None = None,
) -> dict[str, Any]:
    """Verify two reports and compare their medians.

    The returned comparison has its own manifest. ``verdict`` is one of
    ``candidate_faster``, ``candidate_slower``, ``within_tolerance``, or
    ``invalid_reports``.
    """
    if not _is_number(tolerance_rel) or tolerance_rel < 0:
        raise ProductError("tolerance_rel must be a non-negative number")

    baseline_check = verify_report(baseline, check_files=check_files)
    candidate_check = verify_report(candidate, check_files=check_files)
    checks = list(baseline_check["checks"])
    checks.extend({"name": f"candidate/{item['name']}", **item} for item in candidate_check["checks"])

    if not baseline_check["ok"] or not candidate_check["ok"]:
        result: dict[str, Any] = {
            "schema": COMPARISON_SCHEMA,
            "product": PRODUCT_NAME,
            "version": VERSION,
            "created_utc": _utcnow(),
            "baseline_run_id": baseline.get("run_id") if isinstance(baseline, dict) else None,
            "candidate_run_id": candidate.get("run_id") if isinstance(candidate, dict) else None,
            "baseline_manifest_sha256": baseline.get("manifest_sha256")
            if isinstance(baseline, dict)
            else None,
            "candidate_manifest_sha256": candidate.get("manifest_sha256")
            if isinstance(candidate, dict)
            else None,
            "baseline_report": baseline_report,
            "candidate_report": candidate_report,
            "baseline_median_s": baseline.get("median_s")
            if isinstance(baseline, dict)
            else None,
            "candidate_median_s": candidate.get("median_s")
            if isinstance(candidate, dict)
            else None,
            "ratio_candidate_over_baseline": None,
            "tolerance_rel": tolerance_rel,
            "verdict": "invalid_reports",
            "checks": checks,
        }
        result["manifest_sha256"] = _sha256_json(_comparison_manifest(result))
        return result

    baseline_median = float(baseline["median_s"])
    candidate_median = float(candidate["median_s"])
    if baseline_median <= 0 or candidate_median < 0:
        result = {
            "schema": COMPARISON_SCHEMA,
            "product": PRODUCT_NAME,
            "version": VERSION,
            "created_utc": _utcnow(),
            "baseline_run_id": baseline["run_id"],
            "candidate_run_id": candidate["run_id"],
            "baseline_manifest_sha256": baseline["manifest_sha256"],
            "candidate_manifest_sha256": candidate["manifest_sha256"],
            "baseline_report": baseline_report,
            "candidate_report": candidate_report,
            "baseline_median_s": baseline_median,
            "candidate_median_s": candidate_median,
            "ratio_candidate_over_baseline": None,
            "tolerance_rel": tolerance_rel,
            "verdict": "invalid_reports",
            "checks": checks,
        }
        result["manifest_sha256"] = _sha256_json(_comparison_manifest(result))
        return result

    ratio = candidate_median / baseline_median
    if ratio <= 1.0 - tolerance_rel:
        verdict = "candidate_faster"
    elif ratio >= 1.0 + tolerance_rel:
        verdict = "candidate_slower"
    else:
        verdict = "within_tolerance"

    result = {
        "schema": COMPARISON_SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "created_utc": _utcnow(),
        "baseline_run_id": baseline["run_id"],
        "candidate_run_id": candidate["run_id"],
        "baseline_manifest_sha256": baseline["manifest_sha256"],
        "candidate_manifest_sha256": candidate["manifest_sha256"],
        "baseline_report": baseline_report,
        "candidate_report": candidate_report,
        "baseline_median_s": baseline_median,
        "candidate_median_s": candidate_median,
        "ratio_candidate_over_baseline": round(ratio, 6),
        "tolerance_rel": tolerance_rel,
        "verdict": verdict,
        "checks": checks,
    }
    result["manifest_sha256"] = _sha256_json(_comparison_manifest(result))
    return result


def _source_link_check(
    report: dict[str, Any],
    *,
    key: str,
    expected_manifest: str | None,
    check_files: bool,
) -> dict[str, Any]:
    path = report.get(key)
    if not isinstance(path, str) or not path:
        return {
            "name": f"{key}_link",
            "ok": True,
            "detail": "no source report path recorded",
        }
    source_path = Path(path)
    if not source_path.exists():
        return {
            "name": f"{key}_link",
            "ok": True,
            "detail": f"source report not present at {path}; source manifest is committed",
        }
    try:
        source = json.loads(source_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return {
            "name": f"{key}_link",
            "ok": False,
            "detail": f"could not read source report: {exc}",
        }
    if source.get("schema") != SCHEMA:
        return {
            "name": f"{key}_link",
            "ok": False,
            "detail": f"source report has unexpected schema {source.get('schema')!r}",
        }
    verification = verify_report(source, check_files=check_files)
    if not verification["ok"]:
        return {
            "name": f"{key}_link",
            "ok": False,
            "detail": "source report failed verification",
        }
    if expected_manifest is not None and source.get("manifest_sha256") != expected_manifest:
        return {
            "name": f"{key}_link",
            "ok": False,
            "detail": "source report manifest does not match the comparison",
        }
    return {
        "name": f"{key}_link",
        "ok": True,
        "detail": f"source report verified: {path}",
    }


def verify_comparison(report: dict[str, Any], *, check_files: bool = True) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []

    def check(name: str, ok: bool, detail: str = "") -> bool:
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
        return bool(ok)

    if not isinstance(report, dict):
        return {
            "ok": False,
            "checks": [{"name": "schema", "ok": False, "detail": "comparison is not an object"}],
        }

    check(
        "schema",
        report.get("schema") == COMPARISON_SCHEMA,
        f"schema={report.get('schema')!r}",
    )
    check("product", report.get("product") == PRODUCT_NAME, f"product={report.get('product')!r}")

    try:
        manifest_ok = _sha256_json(_comparison_manifest(report)) == report.get(
            "manifest_sha256"
        )
    except (TypeError, ValueError) as exc:
        manifest_ok = False
        checks.append({"name": "manifest", "ok": False, "detail": str(exc)})
    if manifest_ok:
        checks.append({"name": "manifest", "ok": True, "detail": "manifest matches evidence"})
    else:
        checks.append({"name": "manifest", "ok": False, "detail": "manifest does not match evidence"})

    baseline_median = report.get("baseline_median_s")
    candidate_median = report.get("candidate_median_s")
    ratio = report.get("ratio_candidate_over_baseline")
    tolerance = report.get("tolerance_rel")
    verdict = report.get("verdict")

    check(
        "medians",
        _is_number(baseline_median)
        and _is_number(candidate_median)
        and baseline_median > 0
        and candidate_median >= 0,
        "medians are non-negative numbers with baseline > 0",
    )
    check(
        "tolerance",
        _is_number(tolerance) and tolerance >= 0,
        "tolerance_rel is a non-negative number",
    )
    if (
        _is_number(baseline_median)
        and _is_number(candidate_median)
        and baseline_median > 0
        and _is_number(ratio)
        and _is_number(tolerance)
    ):
        expected_ratio = candidate_median / baseline_median
        check(
            "ratio_consistent",
            abs(ratio - expected_ratio) <= 1e-6,
            f"ratio matches medians ({expected_ratio:.6f})",
        )
        if ratio <= 1.0 - tolerance:
            expected_verdict = "candidate_faster"
        elif ratio >= 1.0 + tolerance:
            expected_verdict = "candidate_slower"
        else:
            expected_verdict = "within_tolerance"
        check(
            "verdict_consistent",
            verdict == expected_verdict,
            f"verdict matches ratio/tolerance ({expected_verdict})",
        )
    else:
        check("ratio_consistent", False, "ratio is not a number")
        check("verdict_consistent", False, "verdict cannot be evaluated")

    if verdict == "invalid_reports":
        # Invalid-report comparisons are still manifests; the embedded checks
        # explain why the source reports failed.
        check("invalid_reports_explained", bool(report.get("checks")), "embedded checks are present")

    checks.append(_source_link_check(report, key="baseline_report", expected_manifest=report.get("baseline_manifest_sha256"), check_files=check_files))
    checks.append(_source_link_check(report, key="candidate_report", expected_manifest=report.get("candidate_manifest_sha256"), check_files=check_files))

    return {"ok": all(item["ok"] for item in checks), "checks": checks}


def report_to_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# BenchReceipt report",
        "",
        f"- Run: `{report.get('run_id', '')}`",
        f"- Result: **{report.get('verdict', '')}**",
        f"- Created: `{report.get('created_utc', '')}`",
        f"- Manifest: `{report.get('manifest_sha256', '')}`",
        "",
        "## Command",
        "",
        "```",
        " ".join(str(part) for part in report.get("command", [])),
        "```",
        "",
        "## Timings",
        "",
        f"- Runs: {report.get('runs')}",
        f"- Median: {report.get('median_s')} s",
        f"- Min/max: {report.get('min_s')} / {report.get('max_s')} s",
        f"- Stdev: {report.get('stdev_s')} s",
        f"- Exit codes: {report.get('exit_codes')}",
        f"- Output stable: {report.get('output_stable')}",
        f"- Target: {report.get('target_ms')} ms",
        "",
        "## Evidence",
        "",
        f"- Inputs: `{report.get('input_files')}`",
        f"- Outputs: `{report.get('output_files')}`",
        f"- Input hashes: `{report.get('input_hashes')}`",
        f"- Output hashes: `{report.get('output_hashes')}`",
        "",
        "## Verify",
        "",
        "Run `benchreceipt verify --report <path>` to check the manifest and files.",
        "",
        "## Limits",
        "",
    ]
    lines.extend(f"- {item}" for item in report.get("limits", []))
    lines.append("")
    return "\n".join(lines)


def verification_to_markdown(result: dict[str, Any]) -> str:
    lines = [
        "# BenchReceipt verification",
        "",
        f"- Result: **{'PASS' if result.get('ok') else 'FAIL'}**",
        "",
        "| Check | OK | Detail |",
        "|---|---|---|",
    ]
    for item in result.get("checks", []):
        lines.append(
            f"| {item.get('name')} | {'yes' if item.get('ok') else 'NO'} | "
            f"{item.get('detail', '')} |"
        )
    lines.append("")
    return "\n".join(lines)


def comparison_to_markdown(result: dict[str, Any]) -> str:
    lines = [
        "# BenchReceipt comparison",
        "",
        f"- Result: **{result.get('verdict', '')}**",
        f"- Baseline: `{result.get('baseline_run_id', '')}` "
        f"({result.get('baseline_median_s')} s)",
        f"- Candidate: `{result.get('candidate_run_id', '')}` "
        f"({result.get('candidate_median_s')} s)",
        f"- Ratio (candidate/baseline): {result.get('ratio_candidate_over_baseline')}",
        f"- Tolerance: {result.get('tolerance_rel')}",
        f"- Manifest: `{result.get('manifest_sha256', '')}`",
        "",
        "## Verify",
        "",
        "Run `benchreceipt verify --report <path>` to check the comparison and "
        "its source reports.",
        "",
    ]
    return "\n".join(lines)


def read_report(path: str | os.PathLike[str]) -> dict[str, Any]:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise ProductError(f"report not found: {path}") from exc
    except json.JSONDecodeError as exc:
        raise ProductError(f"report is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise ProductError("report must be a JSON object")
    if data.get("schema") not in (SCHEMA, COMPARISON_SCHEMA):
        raise ProductError(f"unexpected report schema: {data.get('schema')!r}")
    return data


def read_comparison(path: str | os.PathLike[str]) -> dict[str, Any]:
    report = read_report(path)
    if report.get("schema") != COMPARISON_SCHEMA:
        raise ProductError("report is not a BenchReceipt comparison")
    return report


def write_report(path: str | os.PathLike[str], report: dict[str, Any]) -> None:
    if not isinstance(report, dict) or report.get("schema") not in (
        SCHEMA,
        COMPARISON_SCHEMA,
    ):
        raise ProductError("refusing to write a report with the wrong schema")
    payload = json.dumps(report, indent=2, sort_keys=True) + "\n"
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    import os as _os

    fd = _os.open(target, _os.O_WRONLY | _os.O_CREAT | _os.O_TRUNC, 0o600)
    try:
        _os.fchmod(fd, 0o600)
        _os.write(fd, payload.encode("utf-8"))
    finally:
        _os.close(fd)