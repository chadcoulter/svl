#!/usr/bin/env python3
"""JSON-envelope tests for the SVL agent harness.

The SVL file owns the OpenAI-style response envelope parser, the tool-argument
parser, the transcript, the prompt builder, the budgets and the self-checks.
The host only binds ``llm`` (a scripted JSON response), ``fnd_search`` (a tiny
corpus), ``out`` and the buffer helpers; it never parses the model output.

Run from the repo root:

    python3 -m pytest -q examples/agent_harness/test_agent_json.py
"""

import contextlib
import io
import json
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, REPO)
sys.path.insert(0, HERE)

from agent_host import Agent  # noqa: E402

BASE = os.path.join(HERE, "agent_json.svl")
BASE_SOURCE = open(BASE, encoding="utf-8").read()
CORPUS = {"weather": "sunny, 21C"}


def tool_call(name, args, call_id="c1"):
    """Build an OpenAI-style assistant message with one function call."""
    return json.dumps(
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": call_id,
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args, separators=(",", ":"))},
                }
            ],
        },
        separators=(",", ":"),
    )


def tool_calls(items):
    """Build an assistant message with multiple function calls.

    ``items`` is a list of (name, args_dict) pairs; ids are c1, c2, ...
    """
    calls = []
    for i, (name, args) in enumerate(items, 1):
        calls.append({
            "id": f"c{i}",
            "type": "function",
            "function": {"name": name, "arguments": json.dumps(args, separators=(",", ":"))},
        })
    return json.dumps(
        {"role": "assistant", "content": None, "tool_calls": calls},
        separators=(",", ":"),
    )


def final(text):
    return json.dumps(
        {"role": "assistant", "content": text, "tool_calls": []},
        separators=(",", ":"),
    )


def run_case(source_path, responses, corpus=None):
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
    rc, out, ag = run_case(
        BASE,
        [
            tool_call("calc", {"a": 6, "b": 7, "op": "mul"}),
            tool_call("lookup", {"q": "weather"}),
            final("42 and sunny"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 3
    assert "OK 42" in ag.calls[1][0]
    assert "OK sunny, 21C" in ag.calls[2][0]
    assert "FINAL: 42 and sunny" in out
    assert ag.responses == []


def test_parse_error_recovers(tmp_path):
    rc, out, ag = run_case(
        BASE,
        ["garbage", tool_call("calc", {"a": 6, "b": 7, "op": "mul"}), final("ok")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 3
    assert "ERR invalid model output" in ag.calls[1][0]
    assert "FINAL: ok" in out


def test_unknown_tool_recovers(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("nope", {}), final("ok")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR unknown tool" in ag.calls[1][0]


def test_division_by_zero_recovers(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [
            tool_call("calc", {"a": 6, "b": 0, "op": "div"}),
            tool_call("calc", {"a": 6, "b": 7, "op": "mul"}),
            final("42"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 3
    assert "ERR bad operation or division by zero" in ag.calls[1][0]
    assert "OK 42" in ag.calls[2][0]


def test_bad_operation_recovers(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("calc", {"a": 6, "b": 7, "op": "xor"}), final("ok")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR bad calc arguments" in ag.calls[1][0]


def test_short_args_are_recoverable(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("calc", {"a": 6}), final("ok")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR bad calc arguments" in ag.calls[1][0]


def test_empty_final_is_retried(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [final(""), final("ok")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR invalid model output" in ag.calls[1][0]
    assert "FINAL: ok" in out


def test_missing_envelope_is_retried(tmp_path):
    rc, out, ag = run_case(
        BASE,
        ["{}", final("ok")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR invalid model output" in ag.calls[1][0]


def test_lookup_miss_is_a_tool_result_not_a_parse_error(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("lookup", {"q": "nope"}), final("no weather")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "ERR no result for nope" in ag.calls[1][0]
    assert "FINAL: no weather" in out


def test_final_escapes(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [final('he said "hi"\nsecond')],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 1
    assert 'FINAL: he said "hi"' in out
    assert '\nsecond' in out


def test_lookup_escaped_quote(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("lookup", {"q": 'we"at'}), final("found")],
        corpus={'we"at': "found"},
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "OK found" in ag.calls[1][0]
    assert "FINAL: found" in out


def test_lookup_escaped_backslash(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("lookup", {"q": "a\\b"}), final("found")],
        corpus={"a\\b": "found"},
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "OK found" in ag.calls[1][0]


def test_multiple_tool_calls_one_turn(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [
            tool_calls([
                ("calc", {"a": 6, "b": 7, "op": "mul"}),
                ("lookup", {"q": "weather"}),
            ]),
            final("42 and sunny"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    prompt = ag.calls[1][0]
    assert "c1: OK 42" in prompt
    assert "c2: OK sunny, 21C" in prompt
    assert "FINAL: 42 and sunny" in out
    assert ag.responses == []


def test_multiple_tool_calls_partial_errors(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [
            tool_calls([
                ("calc", {"a": 6, "b": 7, "op": "mul"}),
                ("lookup", {"q": "nope"}),
                ("nope", {}),
            ]),
            final("partial"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    prompt = ag.calls[1][0]
    assert "c1: OK 42" in prompt
    assert "c2: ERR no result for nope" in prompt
    assert "c3: ERR unknown tool" in prompt
    assert "FINAL: partial" in out


def test_eight_tool_calls_at_cap(tmp_path):
    corpus = {f"q{i}": f"r{i}" for i in range(8)}
    rc, out, ag = run_case(
        BASE,
        [
            tool_calls([("lookup", {"q": f"q{i}"}) for i in range(8)]),
            final("done"),
        ],
        corpus=corpus,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert len(ag.queries) == 8
    prompt = ag.calls[1][0]
    for i in range(8):
        assert f"c{i + 1}: OK r{i}" in prompt
    assert "FINAL: done" in out


def test_too_many_tool_calls_rejected(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [
            tool_calls([("lookup", {"q": f"q{i}"}) for i in range(9)]),
            final("too many"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert ag.queries == []
    assert "ERR too many tool calls" in ag.calls[1][0]
    assert "FINAL: too many" in out


def test_malformed_second_call_precedes_execution(tmp_path):
    bad = json.dumps({
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {"id": "c1", "type": "function",
             "function": {"name": "lookup", "arguments": json.dumps({"q": "q1"})}},
            {"id": "c2", "type": "function", "function": {"name": "calc"}},
        ],
    }, separators=(",", ":"))
    rc, out, ag = run_case(
        BASE,
        [bad, final("retry")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert ag.queries == []
    assert "ERR invalid tool call" in ag.calls[1][0]
    assert "FINAL: retry" in out


def test_negative_control_too_many_cap_is_detected(tmp_path):
    """Raise the per-turn cap and the 9-call scenario must stop being rejected."""
    mutated = BASE_SOURCE.replace("const JMAX_CALLS: int = 8", "const JMAX_CALLS: int = 9")
    assert mutated != BASE_SOURCE
    path = tmp_path / "no_cap.svl"
    path.write_text(mutated, encoding="utf-8")
    rc, out, ag = run_case(
        str(path),
        [
            tool_calls([("lookup", {"q": f"q{i}"}) for i in range(9)]),
            final("not capped"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert len(ag.queries) == 9
    assert "ERR too many tool calls" not in ag.calls[1][0]


def test_negative_control_validation_order_is_detected(tmp_path):
    """Invert the pre-execution validation guard and the malformed second call leaks."""
    mutated = BASE_SOURCE.replace("if valid == 0 then {", "if valid == 1 then {")
    assert mutated != BASE_SOURCE
    path = tmp_path / "no_validation.svl"
    path.write_text(mutated, encoding="utf-8")
    bad = json.dumps({
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {"id": "c1", "type": "function",
             "function": {"name": "lookup", "arguments": json.dumps({"q": "q1"})}},
            {"id": "c2", "type": "function", "function": {"name": "calc"}},
        ],
    }, separators=(",", ":"))
    rc, out, ag = run_case(
        str(path),
        [bad, final("retry")],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "q1" in ag.queries
    assert "ERR invalid tool call" not in ag.calls[1][0]


def test_numeric_op(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [
            tool_call("calc", {"a": 6, "b": 7, "op": 2}),
            final("42"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "OK 42" in ag.calls[1][0]


def test_lookup_with_space(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("lookup", {"q": "new york"}), final("windy")],
        corpus={"new york": "windy"},
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "OK windy" in ag.calls[1][0]
    assert "FINAL: windy" in out


def test_max_turns_budget(tmp_path):
    rc, out, ag = run_case(
        BASE,
        [tool_call("calc", {"a": 1, "b": 1, "op": "add"})] * 9,
        corpus=CORPUS,
    )
    assert rc == 3
    assert len(ag.calls) == 8


def test_error_budget(tmp_path):
    rc, out, ag = run_case(BASE, ["garbage"] * 5, corpus=CORPUS)
    assert rc == 2
    assert len(ag.calls) == 4


def test_context_trimming_keeps_newest(tmp_path):
    source = BASE_SOURCE.replace(
        "const MAX_PROMPT: int = 4096",
        "const MAX_PROMPT: int = 1024",
    )
    corpus = {f"q{i}": f"MARKER_{i} " + ("z" * 250) for i in range(1, 5)}
    rc, out, ag = run_source(
        tmp_path,
        source,
        "small_json.svl",
        [
            tool_call("lookup", {"q": "q1"}),
            tool_call("lookup", {"q": "q2"}),
            tool_call("lookup", {"q": "q3"}),
            tool_call("lookup", {"q": "q4"}),
            final("done"),
        ],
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
    responses = [
        tool_call("calc", {"a": 6, "b": 7, "op": "mul"}),
        tool_call("lookup", {"q": "weather"}),
        final("42"),
    ]
    rc1, out1, ag1 = run_case(BASE, list(responses), corpus=CORPUS)
    rc2, out2, ag2 = run_case(BASE, list(responses), corpus=CORPUS)
    assert rc1 == rc2 == 0
    assert out1 == out2
    assert ag1.calls == ag2.calls


def test_negative_control_calc_operation_is_detected():
    """The calc op must be exercised, not just called."""
    rc_ok, out_ok, ag_ok = run_case(
        BASE,
        [
            tool_call("calc", {"a": 6, "b": 7, "op": "mul"}),
            tool_call("lookup", {"q": "weather"}),
            final("42"),
        ],
        corpus=CORPUS,
    )
    mutated = BASE_SOURCE.replace("r.val = a * b", "r.val = a + b")
    assert mutated != BASE_SOURCE
    import tempfile

    fd, path = tempfile.mkstemp(suffix=".svl")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(mutated)
        rc_bad, out_bad, ag_bad = run_case(
            path,
            [
                tool_call("calc", {"a": 6, "b": 7, "op": "mul"}),
                tool_call("lookup", {"q": "weather"}),
                final("13"),
            ],
            corpus=CORPUS,
        )
    finally:
        os.unlink(path)

    assert rc_ok == 0 and rc_bad == 0
    assert "OK 42" in ag_ok.calls[1][0]
    assert "OK 13" in ag_bad.calls[1][0]
    assert "OK 42" not in ag_bad.calls[1][0]


def test_negative_control_parser_mutation_is_detected(tmp_path):
    """If the envelope parser stops recognizing tool_calls, the tool is skipped."""
    mutated = BASE_SOURCE.replace(
        'jkey_eq(kb, klen, "tool_calls")', 'jkey_eq(kb, klen, "tool_call")'
    )
    assert mutated != BASE_SOURCE
    path = tmp_path / "mutated_parser.svl"
    path.write_text(mutated, encoding="utf-8")
    rc, out, ag = run_case(
        str(path),
        [
            tool_call("calc", {"a": 6, "b": 7, "op": "mul"}),
            final("42"),
        ],
        corpus=CORPUS,
    )
    assert rc == 0
    assert len(ag.calls) == 2
    assert "OK 42" not in ag.calls[0][0]
    assert ag.queries == []


def test_self_check_rejects_final_length_mutation(tmp_path):
    """The transcript self-check must catch a final message that is not the full answer."""
    mutated = BASE_SOURCE.replace(
        "append_msg(log, tr, moff, mlen, mkind, content, e.content_len, 2)",
        "append_msg(log, tr, moff, mlen, mkind, content, e.content_len - 1, 2)",
    )
    assert mutated != BASE_SOURCE
    path = tmp_path / "mutated_selfcheck.svl"
    path.write_text(mutated, encoding="utf-8")
    rc, out, ag = run_case(
        str(path),
        [
            tool_call("calc", {"a": 6, "b": 7, "op": "mul"}),
            final("42 and sunny"),
        ],
        corpus=CORPUS,
    )
    assert rc == 4
    assert "EXIT 4" in out
    assert "FINAL:" not in out