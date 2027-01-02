// test5.js - feed L35 chunks to fresh vnc2.wasm, print replies
(async () => {
  const be16 = (v) => [(v >> 8) & 255, v & 255];
  const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const PF = [32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0];
  const enc = new TextEncoder();
  const banner = enc.encode("RFB 003.008\n");
  const si = new Uint8Array([...be16(320), ...be16(200), ...PF, ...be32(4), ...enc.encode("test")]);
  const types = new Uint8Array([2, 1]);
  const chosen = new Uint8Array([2]);
  const ci = new Uint8Array([0]);
  const bytes = await fetch("vnc2.wasm", {cache:"no-store"}).then(r => r.arrayBuffer());
  const mk = () => {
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
    return {ex, feed};
  };
  const hex = (r) => Array.from(r).map(b => b.toString(16).padStart(2, "0")).join(" ");
  // Test A: all 5 combined in one feed
  const combined = new Uint8Array(banner.length + types.length + chosen.length + ci.length + si.length);
  let o = 0;
  for (const c of [banner, types, chosen, ci, si]) { combined.set(c, o); o += c.length; }
  const A = mk();
  const rA = A.feed(combined);
  // Test B: 5 separate feeds
  const B = mk();
  const rB1 = B.feed(banner);
  const rB2 = B.feed(types);
  const rB3 = B.feed(chosen);
  const rB4 = B.feed(ci);
  const rB5 = B.feed(si);
  return {
    A_len: rA.length, A_hex: hex(rA).slice(0, 200),
    A_fb: A.ex.vnc_vnc_fb_w() + "x" + A.ex.vnc_vnc_fb_h(),
    B_lens: [rB1.length, rB2.length, rB3.length, rB4.length, rB5.length],
    B_fb: B.ex.vnc_vnc_fb_w() + "x" + B.ex.vnc_vnc_fb_h(),
    B5_hex: hex(rB5).slice(0, 200)
  };
})()