# Project memory — QMinSky SVL VNC client + RFB harness

## fb_server RFB harness (`/tmp/vncprobe/fb_server.cjs`) — restart rule
- The CURRENT file is healthy: at the 300 ms post-full-frame flush it writes the
  `incremental` **Buffer** (line ~73), and a raw RFB probe confirms full 320x200 +
  red box (10,10,20,20) + green box (300,180,8,8), then the incremental patch returns
  both boxes, process stays alive, log clean.
- An OLDER build wrote the number `0` instead of the Buffer, crashing with
  `ERR_INVALID_ARG_TYPE ... Received type number (0)` and exit 1.
- So: if a background fb_server instance dies/crashes, kill it and restart from the
  CURRENT `/tmp/vncprobe/fb_server.cjs`, then re-verify with the raw RFB probe
  (non-incremental FUR -> full + both boxes; incremental FUR -> both boxes). Do not
  trust stale background instances; the earlier crashes were from the old build.

## Client fix (`site/zz_vnc_client_7719.js`, `makeVncApp`)
- Render path: base full frame (`fullFrame`) + patch list, rebuilt to the canvas on every
  blit (immune to resets between messages). `patchList` folds losslessly into `fullFrame`
  at >200 entries (BGRA round-trip) to keep memory flat.
- Verified end-to-end (real browser + real server via proxy 8000 -> /vnc -> 5901):
  full 320x200 gradient (63999/64000 nonblack) + both boxes; center matches `__fullDiag`.
- Live harness server on 5901: pid 282982 (may change on restart).