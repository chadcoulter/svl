# SVL HTTP/1.1 client with host-provided transport

SVL implements the HTTP/1.1 client protocol: request construction, status
parsing, header lookup, Content-Length and chunked body decoding, and body
comparison.  The host implements only the byte stream (`net_connect`,
`net_write`, `net_read`, `net_close`) and, in internet mode, DNS/TCP/TLS and
the upstream HTTP exchange via Python's `http.client`.  TLS and DNS deliberately
stay on the host side.

## Run

Local protocol suite (six cases against a local test server):

    python3 host.py http_client.svl

Expected:

    OK path status=200 body_len=5
    OK path status=200 body_len=11
    OK path status=200 body_len=11
    OK path status=404 body_len=7
    OK path status=200 body_len=0
    OK path status=200 body_len=9
    RESULT OK

The six cases are: Content-Length, chunked, JSON, 404, empty body, and a
response with no Content-Length (read to close).

Internet through the host:

    python3 host.py http_client.svl --url https://example.com/

The host resolves example.com, opens TCP port 443, performs TLS, and forwards
`GET /`; SVL receives the plaintext response and prints status, length, and
body.  The proxy normalizes `Transfer-Encoding` to `Content-Length`, so the
internet path exercises the Content-Length path; the local suite exercises
chunked separately.

## Layout

- `http_client.svl` — SVL module `http_client`, entry `http_client_main`.
  Externs: `append_lit`, `internet_mode`, `net_connect`/`net_write`/
  `net_read`/`net_close`, `out`, `eq_lit`.  All HTTP logic is in SVL.
- `host.py` — Wasmtime host.  `Server` is the local test endpoint; `Proxy` is
  the host-side upstream forwarder.  `internet_mode()` tells SVL which mode it
  is in.  `out` prints word-array data (pass `body + 4` for the zeros handle);
  `eq_lit` compares a body to a string literal.

## Browser note

`qminsky_os` is a static browser page and has no raw TCP.  To use this client
there, the page needs a host adapter that exposes `net_*` as a WebSocket/fetch
byte stream (or a native/WASI shell with real sockets).  The SVL protocol code
does not change; only the byte-stream externs are reimplemented.