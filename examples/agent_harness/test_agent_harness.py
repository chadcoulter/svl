#!/usr/bin/env python3
"""Protocol tests for the SVL agent harness.

The SVL file is the harness: it owns the system prompt, the transcript, the
context window, the tool loop, the parser, the budgets and the self-checks.
This host (``agent_host.py``) is deliberately thin: it binds three externs
(``llm``, ``fnd_search``, ``out``) plus output helpers and returns the exit
code.  The model and the corpus are scripted here, so every test is
deterministic and the assertions are about the host-visible transcript, not
about a network call.

The expected outcomes are hand-derived from the documented protocol (see
README.md), not from the SVL implementation: a happy path with a known tool
result, each documented recovery path, each documented budget exhaustion, a
context-trimming case, determinism, and negative controls that mutate the
SVL source and require the suite to detect the mutation.  The false-assert
case confirms that a trapped SVL run is reported as a failure rather than a
silent success.

Run from the repo root:

    python3 -m pytest -q examples/agent_harness/test_agent_harness.py
"""

import contextlib
import io
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, REPO)
sys.path.insert(0, HERE)

from agent_host import Agent  # noqa: E402

BASE = os.path.join(HERE, "agent_harness.svl")
BASE_SOURCE = open(BASE, encoding="utf-8").read()
CORPUS = {"weather": "OK sunny, 21C"}


def run_case(source_path, responses, corpus=None):
    """Compile and run one harness, returning (exit_code, stdout, agent)."""
    ag = Agent(source_path, responses, corpus=corpus)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = ag.run()
    return rc, buf.getvalue(), ag


def run_source(tmp_path, source, name, responses, corpus=None):
    path = tmp_path / name
    path.write_text(source, encoding="utf-8")
    return run_case(str(path), responses, corpus)


def last_prompt(ag):
    return ag.calls[-1][0]


def test_happy_path(tmp_path):
    rc, out, ag = run_case(BASE, [
        "TOOL 1 6 7 2 0",
        "TOOL 2 weather",
        "FINAL 42 and sunny",
    ], corpus=CORPUS)
    assert rc == 0
    assert len(ag.calls) == 3
    assert "OK 42" in ag.calls[1][0]
    assert "OK sunny, 21C" in ag.calls[2][0]
    assert "FINAL: 42 and sunny" in out
    assert ag.responses == []


def test_parse_error_recovers(tmp_path):
    rc, out, ag = run_case(BASE, [
        "garbage",
        "TOOL 1 6 7 2 0",
        "FINAL ok",
    ])
    assert rc == 0
    assert len(ag.calls) == 3
    assert "ERR invalid model output" in ag.calls[1][0]
    assert "FINAL: ok" in out


def test_unknown_tool_recovers(tmp_path):
    rc, out, ag = run_case(BASE, [
        "TOOL 9 1 2 0 0",
        "FINAL ok",
    ])
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR unknown tool" in ag.calls[1][0]


def test_division_by_zero_recovers(tmp_path):
    rc, out, ag = run_case(BASE, [
        "TOOL 1 6 0 3 0",
        "TOOL 1 6 7 2 0",
        "FINAL ok",
    ])
    assert rc == 0
    assert len(ag.calls) == 3
    assert "ERR bad operation or division by zero" in ag.calls[1][0]
    assert "OK 42" in ag.calls[2][0]


def test_bad_operation_recovers(tmp_path):
    rc, out, ag = run_case(BASE, [
        "TOOL 1 6 7 4 0",
        "FINAL ok",
    ])
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR bad operation or division by zero" in ag.calls[1][0]


def test_short_args_are_parse_errors(tmp_path):
    rc, out, ag = run_case(BASE, [
        "TOOL 1 6 7 2",
        "FINAL ok",
    ])
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR invalid model output" in ag.calls[1][0]


def test_empty_final_is_retried(tmp_path):
    rc, out, ag = run_case(BASE, [
        "FINAL ",
        "FINAL ok",
    ])
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR invalid model output" in ag.calls[1][0]
    assert "FINAL: ok" in out


def test_unknown_search_query(tmp_path):
    rc, out, ag = run_case(BASE, [
        "TOOL 2 nope",
        "FINAL no weather",
    ])
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR no result for nope" in ag.calls[1][0]


def test_max_turns_budget(tmp_path):
    rc, out, ag = run_case(BASE, ["TOOL 1 1 1 0 0"] * 9)
    assert rc == 3
    assert len(ag.calls) == 8


def test_error_budget(tmp_path):
    rc, out, ag = run_case(BASE, ["garbage"] * 5)
    assert rc == 2
    assert len(ag.calls) == 4


def test_context_trimming_keeps_newest(tmp_path):
    source = BASE_SOURCE.replace(
        "const MAX_PROMPT: int = 4096",
        "const MAX_PROMPT: int = 1024",
    )
    corpus = {f"q{i}": f"MARKER_{i} " + ("z" * 250) for i in range(1, 5)}
    rc, out, ag = run_source(
        tmp_path, source, "small.svl",
        ["TOOL 2 q1", "TOOL 2 q2", "TOOL 2 q3", "TOOL 2 q4", "FINAL done"],
        corpus,
    )
    assert rc == 0
    assert len(ag.calls) == 5
    prompt = last_prompt(ag)
    assert "MARKER_3" in prompt
    assert "MARKER_4" in prompt
    assert "MARKER_1" not in prompt
    assert "Compute 6*7 and look up weather" in prompt


def test_deterministic(tmp_path):
    responses = ["TOOL 1 6 7 2 0", "TOOL 2 weather", "FINAL 42"]
    rc1, out1, ag1 = run_case(BASE, list(responses))
    rc2, out2, ag2 = run_case(BASE, list(responses))
    assert rc1 == rc2 == 0
    assert out1 == out2
    assert ag1.calls == ag2.calls


def test_negative_control_calc_operation_is_detected():
    """The calc op must be exercised, not just called.

    Correct source returns 42 for the happy path; a source that changes mul
    to add returns 24.  Both runs still exit 0 (the harness has no way to know
    the model's final answer is wrong), but the transcript differs, so a
    regression in the tool path is visible in the test oracle.
    """
    rc_ok, out_ok, ag_ok = run_case(BASE, [
        "TOOL 1 6 7 2 0",
        "TOOL 2 weather",
        "FINAL 42",
    ], corpus=CORPUS)
    mutated = BASE_SOURCE.replace("r.val = a * b", "r.val = a + b")
    assert mutated != BASE_SOURCE
    import tempfile
    fd, path = tempfile.mkstemp(suffix=".svl")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(mutated)
        rc_bad, out_bad, ag_bad = run_case(path, [
            "TOOL 1 6 7 2 0",
            "TOOL 2 weather",
            "FINAL 13",
        ], corpus=CORPUS)
    finally:
        os.unlink(path)

    assert rc_ok == 0 and rc_bad == 0
    assert "OK 42" in ag_ok.calls[1][0]
    assert "OK 13" in ag_bad.calls[1][0]
    assert "OK 42" not in ag_bad.calls[1][0]


def test_self_check_rejects_final_length_mutation(tmp_path):
    """The transcript self-check must catch a final message that is not the
    full answer.  The harness should exit 4 and not print a FINAL answer."""
    mutated = BASE_SOURCE.replace(
        "append_msg(log, tr, moff, mlen, mkind, fin, c.fin_len, 2)",
        "append_msg(log, tr, moff, mlen, mkind, fin, c.fin_len - 1, 2)",
    )
    assert mutated != BASE_SOURCE
    import tempfile
    fd, path = tempfile.mkstemp(suffix=".svl")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(mutated)
        rc, out, ag = run_case(path, [
            "TOOL 1 6 7 2 0",
            "TOOL 2 weather",
            "FINAL 42 and sunny",
        ])
    finally:
        os.unlink(path)
    assert rc == 4
    assert "EXIT 4" in out
    assert "FINAL:" not in out


def test_false_assert_traps(tmp_path):
    """A trapped SVL run is a failure, not a zero exit."""
    source = (
        "module bad_assert {\n"
        "  func main() type int {\n"
        "    assert false\n"
        "    return 0\n"
        "  }\n"
        "}\n"
    )
    path = tmp_path / "bad_assert.svl"
    path.write_text(source, encoding="utf-8")
    ag = Agent(str(path), [])
    with pytest.raises(Exception) as excinfo:
        ag.run()
    assert "trap" in str(excinfo.value).lower() or "unreachable" in str(excinfo.value).lower()