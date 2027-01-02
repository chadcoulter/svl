# SVL agent harness (line protocol and JSON envelope)

Two small Hermes-style agent harnesses written in SVL.  The loop, transcript,
prompt builder, response parser, tool dispatch, budgets and self-checks are in
SVL.  The model, the search corpus and the final byte emission are host externs.

- `agent_harness.svl` / `agent_host.py` / `test_agent_harness.py`: the original
  one-line-per-turn protocol (`TOOL 1 ...`, `TOOL 2 ...`, `FINAL ...`).
- `agent_json.svl` / `test_agent_json.py`: the OpenAI-style JSON envelope used
  by the JSON port.  This is the one with Hermes-style `content` /
  `tool_calls[].function.{name,arguments}`.

The host is deliberately thin.  It binds `llm`, `fnd_search`, `out`,
`append_lit`, `key_eq`, `print` and `print_int`; it does not parse the model
output or implement the tools.  `calc` is evaluated in SVL (`calc_int`);
`lookup` is a host corpus call reached after SVL has parsed the `q` argument.

## Host/extern contract

Buffers are plain word arrays.  A string literal in SVL is stored as a length
word followed by 4 chars per 32-bit word (little-endian bytes for ASCII); the
host's `append_lit` unpacks that layout into one char per word.  `out`,
`llm` and `fnd_search` read/write at the pointer they are given (there is no
hidden length word in the data buffers).  `key_eq(a, al, lit)` compares a
parsed key word array with a packed SVL literal and is used by the JSON
parser.  A return of `-1` means cap overflow/error; the SVL side turns that
into a tool error or exit code 2/4, never a silent truncation.
`fnd_search` returns the corpus text as-is; a miss returns a string beginning
`ERR `, which the JSON harness treats as an error observation and does not
prefix with `OK`.

The existing line harness and the JSON harness share `agent_host.py`.  The
ABI fix that made both work (unpacking packed literals and using plain word
offsets) is in `append_lit`; `key_eq` is the only new import for the JSON
harness.

## JSON envelope

```
{"role":"assistant","content":"final text","tool_calls":[]}
{"role":"assistant","content":null,"tool_calls":[
  {"id":"c1","type":"function",
   "function":{"name":"calc","arguments":"{\"a\":6,\"b\":7,\"op\":\"mul\"}"}},
  {"id":"c2","type":"function",
   "function":{"name":"lookup","arguments":"{\"q\":\"weather\"}"}}]}
```

`agent_json.svl` takes the first tool call, extracts `function.name` and the
unescaped `function.arguments` string, parses the flat arguments object
(`a`, `b`, `op` or `q`), dispatches to `calc` or `lookup`, and appends the
raw assistant JSON plus a plain-text tool result to the transcript.  A
malformed envelope or empty final is an observation (`ERR invalid model
output`) and a bounded retry.  Unknown tools, bad ops, bad args and lookup
misses are tool observations, not parse failures.

Exit codes: 0 ok, 2 exhausted model/tool failure budget, 3 turn budget,
4 invariant/self-check.

## Tests

Run both harness suites from the repo root:

```
python3 -m pytest -q examples/agent_harness/test_agent_harness.py \
  examples/agent_harness/test_agent_json.py
```

The JSON suite covers happy path, multi-call turns, partial tool errors,
too-many-calls rejection, malformed-second-call validation-before-execution,
parse recovery, unknown tool, division by zero, bad op, short args, empty
final, missing envelope, lookup miss, numeric op, escaped strings, turn/error
budgets, context trimming, determinism, and negative controls that mutate the
SVL implementation (calc op, parser key, self-check length, too-many cap,
validation guard).  A mutating control must change the observed transcript or
exit code; an expectation-only edit is not a negative control.

## Unported boundary

This is a harness, not Hermes itself.  The model is scripted; tools are a tiny
corpus and an integer calc; there is no gateway, persistence, plugin loader,
TUI, streaming, concurrent host fan-out, nested JSON arguments, or OpenAI
message serialization in the prompt.  The SVL parser handles up to 8 tool
calls per turn, sequentially, and a flat arguments object.  Concurrent
execution, nested argument objects, tool-result streaming and a live Hermes
gateway remain host or later-port work; the claim is the loop/protocol/
parser/budget/self-check core, not a full Hermes replacement.