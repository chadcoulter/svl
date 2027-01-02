# Workgroups

A workgroup is a named, invite-by-slug group with owner/admin/member roles.
Login is SSO-style against the existing QMinSky account store (`tools/qms_accounts.py`);
the workgroup server never stores account passwords. It stores an opaque
per-account auth reference, a display label, and connection records in an
SVL-backed database.

```
browser login (username/password)
        |
        v
QMS account store --scrypt password check--> opaque wg_session cookie
        |
        v
wg_server.py (HTTP, CSRF, rate limit) --> wg_db.py (host bridge)
                                            |
                                            v
                                      wg_core.wasm (SVL kernel)
                                      records + authorization + snapshot
```

## Run

```bash
cd product/qmesh_studio
python3 wg_server.py \
  --port 8765 \
  --accounts-file ~/.qms/accounts.json \
  --db ~/.qms/workgroups.db
```

Open <http://127.0.0.1:8765/wg.html>. Defaults: host `127.0.0.1`, port `8765`,
database `~/.qms/workgroups.db`, accounts `~/.qms/accounts.json`, slot capacity
`512` (`--cap`, max `2048`), session TTL `12h` (`--session-ttl`).

With the OS and its proxy, run `make serve` from `product/qmesh_studio`; it
starts this server on :8765 and the proxy on :8000, reusing an existing :8765
listener. The command above is for standalone use (open :8765/wg.html directly).
A plain static file server cannot proxy `/api/wg/*`; through the OS, use the
proxy on :8000 (`make serve`), and the login form will say so if you try
otherwise.

Create accounts first (the same store the QMinSky OS uses):

```bash
python3 tools/qms_accounts.py --file ~/.qms/accounts.json init
python3 tools/qms_accounts.py --file ~/.qms/accounts.json add \
  --label alice --password-stdin     # paste a password at the prompt
python3 tools/qms_accounts.py --file ~/.qms/accounts.json add \
  --label bob --password-stdin
```

The CLI prints each token once. Token-only accounts can use `X-QMS-Token` or
`Authorization: Bearer` but cannot password-login. Account changes (disable,
enable, rotate, set-password) are picked up without a server restart because
the accounts file is reloaded by mtime.

## Using the UI

1. Sign in with an existing QMS account.
2. **Create a workgroup** with a slug (`a-z`, `0-9`, `.`, `-`; 1-64 chars) and
   a display name (1-96 bytes). The creator becomes owner.
3. Other users find it under **Discover workgroups** and click **Join**. The
   join becomes a pending request; the owner (or an admin) approves it in
   **Awaiting your approval**.
4. Owners/admins can open **Members** to see the roster, approve/reject
   pending requests, revoke a connection, or change roles. Only an owner can
   change roles; admins cannot promote themselves or anyone to owner.
5. A member can leave by revoking their own connection. To come back, they
   click **Join** again; the old revoked row is reused as a fresh pending
   request with the role reset to member, and an owner/admin must approve it.

There is no separate invite/token flow: the slug is the invite. Keep slugs
private if the group should be discoverable only by people who already know
the name; `/api/wg/workgroups` and the Discover list expose all workgroups to
any authenticated user.

## Roles and permissions

| Actor | Approve/reject | Revoke others | Change roles | List roster |
|---|---|---|---|---|
| owner | yes | yes | yes (owner/admin/member) | yes |
| admin | yes | yes | no (kernel rejects non-owner role changes) | yes |
| member | no | only own connection | no | yes (active roster; pending hidden) |
| pending | no | no | no | no (403) |

The creator is owner. A workgroup must always keep at least one active
owner: the last owner cannot demote themselves or be revoked, and an admin
cannot revoke the owner to seize control. Ownership can still move — an owner
can promote another owner and then step down, and the API's `owner` field
follows the live owner connection. Role changes are owner-only by design so an
admin cannot seize control.

## HTTP API

Base: `http://127.0.0.1:8765`. All API paths are `/api/wg/*`. JSON bodies,
`Content-Type: application/json`, max body 64 KiB. Errors return
`{"ok": false, "error": "..."}` with an HTTP status.

### Auth

- `POST /api/wg/login` `{username,password}` -> 200 plus
  `Set-Cookie: wg_session=...; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200`
  (TTL configurable). Response: `{"ok":true,"authenticated":true,"account":{...}}`.
  Wrong password/missing account: 401. Ten failures per IP+username per 60s:
  429 with `Retry-After`; an IP-wide limit of 50 also returns 429. Token auth
  is not affected by the password failure window.
- `POST /api/wg/logout` -> 200 and clears the cookie.
- `GET /api/wg/me` -> the caller's workgroups, pending requests, approvals and
  the public workgroup list.
- Auth can also be `X-QMS-Token: <token>` or `Authorization: Bearer <token>`
  for a token-only account. Token requests are not cookie-authenticated and
  therefore skip the CSRF check.

Cookie-authenticated state changes (`POST` create/join/approve/reject/revoke/
role) require a same-origin `Origin` or `Referer`; otherwise 403. This is a
CSRF guard for browser cookies, not a CORS policy. The server does not send
`Access-Control-Allow-Origin`; cross-origin reads are not a concern for the
JSON endpoints because they require credentials.

### Workgroups

- `GET /api/wg/workgroups` -> all workgroups with counts (public list).
- `POST /api/wg/workgroups` `{slug,name}` -> 201, creator is owner.
  Duplicate slug: 409. Invalid slug/name: 400.
- `POST /api/wg/join` `{slug,device?}` -> 200 with `workgroup`,
  `connection`, `my_role`, `state`. Unknown slug: 404. Already active is
  idempotent (returns the active connection); revoked rows are revived as a
  fresh pending request with role `member`.
- `GET /api/wg/workgroups/<id>/members?pending=0|1` -> `workgroup` and
  `connections`. Requires an active role in the workgroup (pending users get
  403). `pending=1` includes pending requests; without it the roster is
  active-only. Each connection includes `role_name`, `state_name`,
  `user_label`, `user_name`, `device`, `note`, timestamps.

### Connections

- `POST /api/wg/connections/<id>/approve` -> 200; owner/admin only; pending
  only, else 409.
- `POST /api/wg/connections/<id>/reject` -> 200; owner/admin only; pending
  only, else 409.
- `POST /api/wg/connections/<id>/revoke` -> 200; an admin/owner can revoke
  anyone, a member can revoke only their own connection. Active only, else
  409. Revoking the last active owner returns 409 "cannot revoke the last
  owner"; an owner cannot revoke their own connection.
- `POST /api/wg/connections/<id>/role` `{role:"member"|"admin"|"owner"}` (or
  numeric 0/1/2) -> 200; owner only, active only, else 403/409. Changing the
  last active owner's role returns 409 "cannot change the last owner's role".
  Roles are 0 member, 1 admin, 2 owner.

Example:

```bash
curl -c cookies.txt -H 'Content-Type: application/json' \
  -H "Origin: http://127.0.0.1:8765" \
  -d '{"username":"alice","password":"..."}' \
  http://127.0.0.1:8765/api/wg/login

curl -b cookies.txt -H 'Content-Type: application/json' \
  -H "Origin: http://127.0.0.1:8765" \
  -d '{"slug":"alpha","name":"Alpha Team"}' \
  http://127.0.0.1:8765/api/wg/workgroups
```

## Data and persistence

`wg_core.svl` is compiled to `site/wg_core.wasm`. The kernel owns the schema
(users, workgroups, connections, devices), every state transition, every role
decision, and the compact snapshot. `wg_db.py` is only a host bridge: it moves
length-prefixed int arrays in/out of Wasm linear memory, writes the snapshot
atomically, and resets its host bump allocator per HTTP request so memory stays
bounded. `wg_server.py` is the HTTP host: credential verification, opaque
sessions, CSRF, rate limiting, and JSON routing. Policy is not duplicated in
Python.

Snapshot format: `WGB1` + uint32 word count + little-endian uint32 words,
written to a temporary file, `fsync`ed, `chmod 0600`, and `os.replace`d over
the database path. A restart loads the snapshot and continues with the next
id. Sessions are in-memory, so a restart signs browsers out; workgroup data
survives. If the snapshot is corrupt or the wrong length, the server refuses
to start rather than silently discarding data. The host allocator is reset at
the start of each request under the same lock that serializes database calls;
the WASM instance itself is process-global, so run one server process per
database (or shard by database file).

## Tests

```bash
python3 tests/host/test_workgroups.py   # full HTTP flow + restart + rate limit
make test-host                          # includes this test
```

The test creates temporary accounts and a temporary database, covers login,
cookie HttpOnly, token auth, create/duplicate/invalid slug, pending approval,
roster visibility, role authorization, the last-owner guard (the sole owner
cannot demote self or be revoked, and an admin cannot revoke the owner),
multi-owner transfer and the live owner field, self-revoke/rejoin,
cross-origin CSRF, logout, restart persistence, and the 429 password window
(token auth still works). The browser UI flow was exercised separately: Alice
creates a group, Bob joins, Alice approves, Bob sees MEMBER, Alice revokes
Bob, Bob rejoins, and Alice re-approves. The UI was also exercised with the
last-owner guard: an admin's attempt to revoke the owner shows the 409 toast
and leaves the owner active, while revoking a non-owner succeeds.

## Limits

- Single process/global lock; no horizontal sharding or multi-writer concurrency.
- No TLS termination; put a TLS reverse proxy in front and use
  `--secure-cookie` if the proxy preserves the original scheme/host (the CSRF
  check honors `X-Forwarded-Proto`/`X-Forwarded-Host` when set).
- No ban/quarantine flag: a revoked member can rejoin and re-request. Add a
  ban list if revocation must be permanent.
- No automatic owner transfer: an owner can promote another owner and step
  down, but the last owner cannot be removed, so a group cannot be left
  ownerless. The API's `owner` field follows the live owner.
- No invites beyond the slug, no email/verification, no per-workgroup private
  listing, no pagination; `/cap` bounds slots (default 512, max 2048).
- No audit log of role/approval changes in the database; the API returns the
  updated records but does not append a tamper-evident trail.
