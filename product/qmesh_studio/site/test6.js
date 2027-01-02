// test6.js - combined feed WITHOUT SecurityResult, fresh instance
(async () => {
  const be16 = (v) => [(v >> 8) & 255, v & 255];
  const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const PF = [32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0];
  const enc = new TextEncoder();
  const banner = enc.encode("RFB 003.008\n");
  // list of 2 types (1=None, 2=VNC), no count prefix (harness L35 style)
  const list = new Uint8Array([2, 1]);
  const chosen = new Uint8Array([2]);
  const ci = new Uint8Array([0]);
  const si = new Uint8Array([...be16(320), ...be16(200), ...PF, ...be32(4), ...enc.encode("test")]);
  // full WITHOUT SecurityResult: banner + list + chosen + ci + si
  const full = new Uint8Array(banner.length + list.length + chosen.length + ci.length + si.length);
  let o = 0;
  for (const c of [banner, list, chosen, ci, si]) { full.set(c, o); o += c.length; }
  const bytes = await fetch("vnc2.wasm", {cache:"no-store"}).then(r => r.arrayBuffer());
  const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
  const ex = inst.exports;
  const out = ex.vnc_alloc(8192);
  const inb = ex.vnc_alloc(1048576);
  const u32 = new Uint32Array(ex.memory.buffer);
  const feed = (data) => {
    const inBase = inb >>> 2;
    u32[inBase] = data.length;
    for (let i = 0; i < data.length; i++) u32[inBase + 1 + i] = data[i];
    const n = ex.vnc_vnc_feed(inb, data.length);
    const outBase = out >>> 2;
    const r = new Uint8Array(n);
    for (let i = 0; i < n; i++) r[i] = u32[outBase + 1 + i] & 0xff;
    return r;
  };
  const r = feed(full);
  const hex = Array.from(r).map(b => b.toString(16).padStart(2, "0")).join(" ");
  return {fullLen: full.length, replyLen: r.length, replyHex: hex.slice(0, 300), fb: ex.vnc_vnc_fb_w() + "x" + ex.vnc_vnc_fb_h()};
})()