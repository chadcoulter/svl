/*
 * git_core.js — the `git` command for the QMinSky OS terminal.
 *
 * The protocol kernel is SVL (examples/git_svl/gitsvl.svl -> git_svl.wasm):
 * SHA-1, blob/tree/commit object bytes and ids, tree ordering, the v2 index
 * file, commit parsing, and the HEAD/index/worktree status comparison all run
 * in the kernel.  This host owns the OS virtual filesystem, refs, the object
 * store encoding (base64 in the text-only VFS, so objects are stored
 * uncompressed), time/identity, and terminal rendering.
 *
 * Commands: init, status, add, commit, log, show, ls-files, rev-parse,
 *           cat-file, ls-tree, help.
 */
(function (global) {
  'use strict';

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // ---------------------------------------------------------------- bytes
  function b64encode(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(s);
  }

  function b64decode(text) {
    const s = atob(String(text).replace(/\s+/g, ''));
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }

  // Git stores loose objects as zlib("<type> <len>\\0" + body).  The OS VFS
  // is text-only and the kernel returns the body, so the host keeps the
  // canonical *uncompressed* object (header included) as base64.  The object
  // id is SHA-1 of exactly these bytes, and the export step only adds zlib.
  function makeCanon(type, body) {
    const hdr = enc.encode(type + ' ' + body.length + '\0');
    const out = new Uint8Array(hdr.length + body.length);
    out.set(hdr, 0);
    out.set(body, hdr.length);
    return out;
  }

  function canonNul(canon) {
    for (let i = 0; i < canon.length && i < 64; i++) if (canon[i] === 0) return i;
    return -1;
  }

  function objType(canon) {
    if (!canon) return null;
    const nul = canonNul(canon);
    if (nul < 0) return null;
    return dec.decode(canon.subarray(0, canon.indexOf(32)));
  }

  function objBody(canon) {
    const nul = canonNul(canon);
    return nul < 0 ? null : canon.subarray(nul + 1);
  }

  function be32(v) {
    return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  }

  function cat(...parts) {
    const out = [];
    for (const p of parts) {
      if (typeof p === 'number') out.push(p & 255);
      else for (const b of p) out.push(b & 255);
    }
    return Uint8Array.from(out);
  }

  // ------------------------------------------------------------ wasm kernel
  let modulePromise = null;
  let instancePromise = null;
  let sys = { req: new Uint8Array(0), out: [] };

  function ensure() {
    if (!modulePromise) {
      modulePromise = fetch('git_svl.wasm', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) throw new Error('git_svl.wasm: HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => new WebAssembly.Module(b));
    }
    if (!instancePromise) {
      instancePromise = modulePromise.then((mod) => {
        const imports = {
          env: {
            req_byte: (i) => (i >= 0 && i < sys.req.length ? sys.req[i] : 0),
            req_len: () => sys.req.length,
            emit_byte: (b) => {
              sys.out.push(b & 255);
              return b & 255;
            },
            print: () => 0,
            print_int: () => 0,
          },
        };
        return WebAssembly.instantiate(mod, imports).then((r) => (r.instance ? r.instance : r));
      });
    }
    return instancePromise;
  }

  function u32(b, off) {
    return ((b[off] << 24) >>> 0) + (b[off + 1] << 16) + (b[off + 2] << 8) + b[off + 3];
  }

  function decodeReply(data) {
    const r = { objects: [], texts: [], raw: [], errors: [], entries: [], commits: [], tree: [], diffs: [], dlines: [], diff_meta: null, ignore: [] };
    let i = 0;
    while (i < data.length) {
      const tag = data[i++];
      if (tag === 0) break;
      if (tag === 1) {
        const oid = String.fromCharCode.apply(null, data.subarray(i, i + 40));
        i += 40;
        i += 1; // newline
        const n = u32(data, i);
        i += 4;
        const body = data.slice(i, i + n);
        i += n;
        r.objects.push({ oid, body });
      } else if (tag === 2) {
        const n = u32(data, i);
        i += 4;
        r.texts.push(data.slice(i, i + n));
        i += n;
      } else if (tag === 8) {
        const n = u32(data, i);
        i += 4;
        r.raw.push(data.slice(i, i + n));
        i += n;
      } else if (tag === 3) {
        const n = u32(data, i);
        i += 4;
        r.errors.push(dec.decode(data.slice(i, i + n)));
        i += n;
      } else if (tag === 4) {
        const plen = u32(data, i);
        i += 4;
        const path = dec.decode(data.slice(i, i + plen));
        i += plen;
        const mode = u32(data, i);
        i += 4;
        let oid = '';
        for (let k = 0; k < 20; k++) oid += data[i + k].toString(16).padStart(2, '0');
        i += 20;
        const size = u32(data, i);
        i += 4;
        const mtime = u32(data, i);
        i += 4;
        r.entries.push({ path, mode, oid, size, mtime: mtime | 0 });
      } else if (tag === 5) {
        let tree = '';
        for (let k = 0; k < 20; k++) tree += data[i + k].toString(16).padStart(2, '0');
        i += 20;
        const npar = u32(data, i);
        i += 4;
        const parents = [];
        for (let k = 0; k < npar; k++) {
          let p = '';
          for (let j = 0; j < 20; j++) p += data[i + j].toString(16).padStart(2, '0');
          i += 20;
          parents.push(p);
        }
        const alen = u32(data, i);
        i += 4;
        const author = dec.decode(data.slice(i, i + alen));
        i += alen;
        const clen = u32(data, i);
        i += 4;
        const committer = dec.decode(data.slice(i, i + clen));
        i += clen;
        const mlen = u32(data, i);
        i += 4;
        const message = dec.decode(data.slice(i, i + mlen));
        i += mlen;
        r.commits.push({ tree, parents, author, committer, message });
      } else if (tag === 6) {
        const mlen = u32(data, i);
        i += 4;
        const mode = dec.decode(data.slice(i, i + mlen));
        i += mlen;
        const nlen = u32(data, i);
        i += 4;
        const name = dec.decode(data.slice(i, i + nlen));
        i += nlen;
        let oid = '';
        for (let k = 0; k < 20; k++) oid += data[i + k].toString(16).padStart(2, '0');
        i += 20;
        r.tree.push({ mode, name, oid });
      } else if (tag === 7) {
        const x = String.fromCharCode(data[i++]);
        const y = String.fromCharCode(data[i++]);
        const plen = u32(data, i);
        i += 4;
        const path = dec.decode(data.slice(i, i + plen));
        i += plen;
        r.diffs.push({ x, y, path });
      } else if (tag === 9) {
        const kind = String.fromCharCode(data[i++]);
        const n = u32(data, i);
        i += 4;
        r.dlines.push([kind, data.slice(i, i + n)]);
        i += n;
      } else if (tag === 10) {
        const oldN = u32(data, i);
        i += 4;
        const newN = u32(data, i);
        i += 4;
        r.diff_meta = { old: oldN, new: newN, fallback: !!data[i] };
        i += 1;
      } else if (tag === 11) {
        const n = u32(data, i);
        i += 4;
        r.ignore.push(data.slice(i, i + n));
        i += n;
      } else {
        throw new Error('git: bad kernel record ' + tag);
      }
    }
    return r;
  }

  async function invoke(name, payload) {
    const inst = await ensure();
    sys.req = payload instanceof Uint8Array ? payload : Uint8Array.from(payload || []);
    sys.out = [];
    const fn = inst.exports['gitsvl_' + name];
    if (typeof fn !== 'function') throw new Error('git: kernel export missing: ' + name);
    const rc = fn();
    if (rc !== 0) throw new Error('git: kernel ' + name + ' returned ' + rc);
    return decodeReply(Uint8Array.from(sys.out));
  }

  // ---------------------------------------------------------------- the VFS
  const join = (a, b) => (a === '/' ? '/' + b : a + '/' + b).replace(/\/+/g, '/');

  function exists(p) {
    return !!(OS.fs.files[p] || OS.fs.dirs.includes(p));
  }

  function ensureDir(p) {
    p = normalizePath(p, '/');
    if (p === '/') return;
    const parts = p.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur + '/' + part;
      if (!OS.fs.dirs.includes(cur) && !OS.fs.files[cur]) mkdir(cur);
    }
  }

  function putText(p, text) {
    ensureDir(p.slice(0, p.lastIndexOf('/')) || '/');
    writeFileRaw(p, text);
  }

  function getText(p) {
    const t = readFile(p);
    return t == null ? null : t;
  }

  function rmPath(p) {
    if (OS.fs.files[p] || OS.fs.dirs.includes(p)) removePath(p);
  }

  function relTo(root, abs) {
    return root === '/' ? abs.replace(/^\//, '') : abs.slice(root.length + 1);
  }

  function absOf(root, rel) {
    return root === '/' ? '/' + rel : root + '/' + rel;
  }

  // ------------------------------------------------------------------ repo
  function findRepo(cwd) {
    let p = normalizePath(cwd || '/', '/');
    for (;;) {
      const git = join(p, '.git');
      if (OS.fs.dirs.includes(git)) return { root: p, git };
      if (p === '/') return null;
      p = p.slice(0, p.lastIndexOf('/')) || '/';
    }
  }

  function requireRepo(sh) {
    const repo = findRepo(sh.cwd);
    if (!repo) {
      const e = new Error('not a git repository (or any of the parent directories): .git');
      e.git = true;
      throw e;
    }
    return repo;
  }

  function readHead(repo) {
    const raw = getText(join(repo.git, 'HEAD'));
    if (!raw) return { branch: 'master', refPath: join(repo.git, 'refs/heads/master'), oid: null };
    const t = raw.trim();
    if (t.startsWith('ref: ')) {
      const ref = t.slice(5).trim();
      const oidText = (getText(join(repo.git, ref)) || '').trim();
      return {
        branch: ref.replace(/^refs\/heads\//, ''),
        refPath: join(repo.git, ref),
        oid: /^[0-9a-f]{40}$/.test(oidText) ? oidText : null,
      };
    }
    return { branch: null, refPath: null, oid: /^[0-9a-f]{40}$/.test(t) ? t : null };
  }

  function writeRef(repo, refPath, oid) {
    ensureDir(refPath.slice(0, refPath.lastIndexOf('/')));
    putText(refPath, oid + '\n');
  }

  function objPath(repo, oid) {
    return join(repo.git, 'objects/' + oid.slice(0, 2) + '/' + oid.slice(2));
  }

  function putObject(repo, oid, body) {
    putText(objPath(repo, oid), b64encode(body) + '\n');
  }

  function getObject(repo, oid) {
    const t = getText(objPath(repo, oid));
    if (t == null) return null;
    try {
      return b64decode(t);
    } catch (e) {
      return null;
    }
  }

  async function blobOid(bytes, store, repo) {
    const rep = await invoke('blob_main', bytes);
    if (!rep.objects.length) throw new Error('git: kernel produced no blob object');
    const { oid, body } = rep.objects[0];
    if (store) putObject(repo, oid, makeCanon('blob', body));
    return oid;
  }

  // ----------------------------------------------------------------- index
  async function loadIndex(repo) {
    const raw = getText(join(repo.git, 'index'));
    if (!raw || !raw.trim()) return [];
    let bytes;
    try {
      bytes = b64decode(raw);
    } catch (e) {
      throw new Error('index file is not valid base64');
    }
    const rep = await invoke('parse_index_main', bytes);
    if (rep.errors.length) throw new Error('index file is corrupt or has an unsupported version');
    if (rep.entries.length !== u32(bytes, 8)) {
      throw new Error('index entry count does not match its header');
    }
    return rep.entries;
  }

  async function saveIndex(repo, entries) {
    const parts = [];
    parts.push(be32(entries.length));
    for (const e of entries) {
      const path = enc.encode(e.path);
      parts.push(be32(e.mtime >>> 0), be32(e.size >>> 0), be32(e.mode >>> 0));
      for (let k = 0; k < 20; k++) parts.push(parseInt(e.oid.slice(2 * k, 2 * k + 2), 16));
      parts.push(be32(path.length), path);
    }
    const rep = await invoke('index_main', cat(...parts));
    if (!rep.objects.length) throw new Error('git: kernel produced no index');
    putText(join(repo.git, 'index'), b64encode(rep.objects[0].body) + '\n');
  }

  // ------------------------------------------------------- tree / commit
  function modeKind(mode) {
    if (mode === 0o40000) return 2;
    if (mode === 0o100755) return 3;
    if (mode === 0o120000) return 4;
    return 1;
  }

  function kindMode(kind) {
    if (kind === 2) return 0o40000;
    if (kind === 3) return 0o100755;
    if (kind === 4) return 0o120000;
    return 0o100644;
  }

  function packTreeEntries(list) {
    const parts = [be32(list.length)];
    for (const e of list) {
      const name = enc.encode(e.name);
      parts.push([e.kind], [(name.length >> 8) & 255, name.length & 255], name);
      for (let k = 0; k < 20; k++) parts.push(parseInt(e.oid.slice(2 * k, 2 * k + 2), 16));
    }
    return cat(...parts);
  }

  async function buildTrees(repo, entries) {
    const rootNode = { files: [], dirs: new Map() };
    for (const e of entries) {
      const parts = e.path.split('/');
      let node = rootNode;
      for (let i = 0; i < parts.length - 1; i++) {
        let d = node.dirs.get(parts[i]);
        if (!d) {
          d = { files: [], dirs: new Map() };
          node.dirs.set(parts[i], d);
        }
        node = d;
      }
      node.files.push({ name: parts[parts.length - 1], oid: e.oid, mode: e.mode });
    }
    async function emitNode(node) {
      const list = [];
      for (const f of node.files) list.push({ kind: modeKind(f.mode), name: f.name, oid: f.oid });
      for (const [name, child] of node.dirs) {
        list.push({ kind: 2, name, oid: await emitNode(child) });
      }
      const rep = await invoke('tree_main', packTreeEntries(list));
      if (!rep.objects.length) throw new Error('git: kernel produced no tree');
      putObject(repo, rep.objects[0].oid, makeCanon('tree', rep.objects[0].body));
      return rep.objects[0].oid;
    }
    return emitNode(rootNode);
  }

  async function readTreeFiles(repo, commitOid) {
    commitOid = await peelOid(repo, commitOid);
    const out = [];
    const seen = new Set();
    async function walk(treeOid, prefix) {
      if (seen.has(treeOid)) return;
      seen.add(treeOid);
      const canon = getObject(repo, treeOid);
      const body = objBody(canon);
      if (!body || objType(canon) !== 'tree') throw new Error('missing tree object ' + treeOid);
      const rep = await invoke('tree_list_main', body);
      for (const e of rep.tree) {
        const p = prefix ? prefix + '/' + e.name : e.name;
        if (e.mode === '40000') await walk(e.oid, p);
        else out.push({ path: p, oid: e.oid, mode: parseInt(e.mode, 8) });
      }
    }
    const commitCanon = getObject(repo, commitOid);
    const commitObj = objBody(commitCanon);
    if (!commitObj || objType(commitCanon) !== 'commit') throw new Error('bad object ' + commitOid);
    const parsed = await invoke('parse_commit_main', commitObj);
    if (!parsed.commits.length) throw new Error('bad commit ' + commitOid);
    await walk(parsed.commits[0].tree, '');
    return out;
  }

  function worktreeFiles(repo) {
    const prefix = repo.root === '/' ? '/' : repo.root + '/';
    const out = [];
    for (const f of Object.keys(OS.fs.files)) {
      const nf = normalizePath(f, '/');
      if (nf !== f) continue;
      if (!nf.startsWith(prefix)) continue;
      const rel = relTo(repo.root, nf);
      if (rel === '.git' || rel.startsWith('.git/')) continue;
      out.push({ abs: nf, rel });
    }
    out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    return out;
  }

  // ------------------------------------------------- shared host helpers
  function packMap(list) {
    const parts = [be32(list.length)];
    for (const e of list) {
      const p = enc.encode(e.path);
      parts.push(be32(p.length), p);
      for (let k = 0; k < 20; k++) parts.push(parseInt(e.oid.slice(2 * k, 2 * k + 2), 16));
    }
    return cat(...parts);
  }

  function packIgnore(patterns, rels) {
    const parts = [be32(patterns.length), patterns, be32(rels.length)];
    for (const r of rels) {
      const p = enc.encode(r);
      parts.push(be32(p.length), p);
    }
    return cat(...parts);
  }

  async function ignoredSet(repo, rels) {
    const gi = getText(join(repo.root, '.gitignore'));
    if (!gi || !rels.length) return new Set();
    const rep = await invoke('ignore_main', packIgnore(enc.encode(gi), rels));
    return new Set((rep.ignore || []).map((b) => dec.decode(b)));
  }

  function listHeads(repo) {
    const dir = join(repo.git, 'refs/heads');
    const pre = dir + '/';
    return Object.keys(OS.fs.files)
      .filter((p) => p.startsWith(pre) && !p.slice(pre.length).includes('/'))
      .map((p) => p.slice(pre.length))
      .sort();
  }

  function headRefPath(repo, name) {
    return join(repo.git, 'refs/heads/' + name);
  }

  function validBranchName(name) {
    return !!name && /^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(name) &&
      !name.includes('..') && !name.endsWith('/') && !name.endsWith('.lock') &&
      !name.endsWith('.');
  }

  function blobContent(repo, oid) {
    const obj = getObject(repo, oid);
    if (!obj || objType(obj) !== 'blob') throw new Error('missing blob ' + oid);
    return dec.decode(objBody(obj));
  }

  // Peel an annotated tag to the object it points at (one level, repeated).
  async function peelOid(repo, oid) {
    let cur = oid;
    for (let hops = 0; hops < 8; hops++) {
      const canon = getObject(repo, cur);
      if (!canon) return cur;
      const type = objType(canon);
      if (type !== 'tag') return cur;
      const body = dec.decode(objBody(canon));
      const m = /^object ([0-9a-f]{40})/m.exec(body);
      if (!m) return cur;
      cur = m[1];
    }
    return cur;
  }

  async function computeStatus(repo) {
    const head = readHead(repo);
    const headFiles = head.oid ? await readTreeFiles(repo, head.oid) : [];
    const index = await loadIndex(repo);
    const work = worktreeFiles(repo);
    const indexSet = new Set(index.map((e) => e.path));
    const ignored = await ignoredSet(repo, work.map((w) => w.rel));
    const workHashed = [];
    for (const w of work) {
      if (!indexSet.has(w.rel) && ignored.has(w.rel)) continue;
      const text = getText(w.abs) || '';
      workHashed.push({ path: w.rel, oid: await blobOid(enc.encode(text), false) });
    }
    const rep = await invoke('status_main', cat(packMap(headFiles), packMap(index), packMap(workHashed)));
    return { head, headFiles, index, work, workHashed, ignored, diffs: rep.diffs };
  }

  // Replace the working tree + index with a commit's tree.  The caller has
  // already established that local changes will not be lost.
  async function applyCommitToWorktree(repo, commitOid) {
    const head = readHead(repo);
    const curFiles = head.oid ? await readTreeFiles(repo, head.oid) : [];
    const targetFiles = commitOid ? await readTreeFiles(repo, commitOid) : [];
    const curMap = new Map(curFiles.map((f) => [f.path, f]));
    const targetMap = new Map(targetFiles.map((f) => [f.path, f]));
    for (const f of targetFiles) {
      if (!curMap.has(f.path)) {
        const abs = absOf(repo.root, f.path);
        if (getText(abs) != null && getText(abs) !== blobContent(repo, f.oid)) {
          throw new Error(`untracked working tree file '${f.path}' would be overwritten by checkout`);
        }
      }
    }
    for (const f of curFiles) {
      if (!targetMap.has(f.path)) {
        const abs = absOf(repo.root, f.path);
        if (getText(abs) != null) rmAt(abs);
      }
    }
    const entries = [];
    for (const f of targetFiles) {
      const abs = absOf(repo.root, f.path);
      const text = blobContent(repo, f.oid);
      if (getText(abs) !== text) putText(abs, text);
      entries.push({
        path: f.path, mode: f.mode, oid: f.oid,
        size: enc.encode(text).length,
        mtime: Math.floor((OS.fs.files[abs] && OS.fs.files[abs].updated || Date.now()) / 1000),
      });
    }
    await saveIndex(repo, entries);
  }

  function rmAt(abs) {
    if (OS.fs.files[abs] || OS.fs.dirs.includes(abs)) removePath(abs);
  }

  async function isAncestor(repo, maybeAncestor, oid) {
    let cur = oid;
    let hops = 0;
    while (cur && hops < 2000) {
      if (cur === maybeAncestor) return true;
      const canon = getObject(repo, cur);
      if (!canon || objType(canon) !== 'commit') return false;
      const parsed = await invoke('parse_commit_main', objBody(canon));
      if (!parsed.commits.length) return false;
      cur = parsed.commits[0].parents[0] || null;
      hops += 1;
    }
    return false;
  }

  function isBinary(bytes) {
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0) return true;
    return false;
  }

  function entryBytes(repo, ent) {
    if (!ent) return new Uint8Array(0);
    if (ent.text != null) return enc.encode(ent.text);
    const canon = getObject(repo, ent.oid);
    return canon ? objBody(canon) : new Uint8Array(0);
  }

  async function diffBlobOps(repo, aEnt, bEnt) {
    const ab = entryBytes(repo, aEnt);
    const bb = entryBytes(repo, bEnt);
    if (isBinary(ab) || isBinary(bb)) return { binary: true, ops: [] };
    const payload = cat(be32(ab.length), ab, be32(bb.length), bb);
    const rep = await invoke('diff_main', payload);
    const ops = rep.dlines.map(([kind, bytes]) => ({ kind, text: dec.decode(bytes) }));
    return { binary: false, ops, meta: rep.diff_meta, aBytes: ab, bBytes: bb };
  }

  // ------------------------------------------------------------ commands
  const L = (text, cls = 'out') => ({ text: String(text), cls });

  function oidHex(bytes) {
    let s = '';
    for (const b of bytes) s += b.toString(16).padStart(2, '0');
    return s;
  }

  async function cmdInit(tokens, sh) {
    const arg = tokens[2] && !tokens[2].startsWith('-') ? tokens[2] : null;
    const target = arg ? normalizePath(arg, sh.cwd) : normalizePath(sh.cwd, '/');
    if (findRepo(target) && normalizePath(findRepo(target).root, '/') === target) {
      return [L(`Reinitialized existing Git repository in ${join(target, '.git')}/`, 'dim')];
    }
    const git = join(target, '.git');
    ensureDir(target);
    for (const d of ['.git', '.git/objects', '.git/objects/info', '.git/objects/pack',
                     '.git/refs', '.git/refs/heads', '.git/refs/tags', '.git/info']) {
      ensureDir(join(target, d));
    }
    putText(join(git, 'HEAD'), 'ref: refs/heads/master\n');
    putText(join(git, 'config'), '[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n');
    putText(join(git, 'description'), 'QMinSky OS repository (SVL git core)\n');
    return [
      L(`Initialized empty Git repository in ${git}/`, 'ok'),
      L('  objects are stored base64-encoded in the text-only OS VFS (uncompressed)', 'dim'),
    ];
  }

  async function cmdStatus(repo, tokens, sh) {
    const st = await computeStatus(repo);
    const staged = st.diffs.filter((d) => d.x !== ' ' && d.x !== '?');
    const unstaged = st.diffs.filter((d) => d.y !== ' ' && d.x !== '?');
    const untracked = st.diffs.filter((d) => d.x === '?');

    const out = [L(`On branch ${st.head.branch || '(detached HEAD)'}`, 'ok')];
    if (st.ignored && st.ignored.size) out.push(L(`ignored: ${st.ignored.size} path(s) via .gitignore`, 'dim'));
    if (!st.head.oid) out.push(L('', 'out'), L('No commits yet', 'dim'));
    const label = { A: 'new file:  ', M: 'modified:  ', D: 'deleted:   ' };
    if (staged.length) {
      out.push(L('', 'out'), L('Changes to be committed:', 'ok'));
      for (const d of staged) out.push(L(`  ${label[d.x] || d.x + '         '} ${d.path}`, 'out'));
    }
    if (unstaged.length) {
      out.push(L('', 'out'), L('Changes not staged for commit:', 'warn'));
      for (const d of unstaged) out.push(L(`  ${label[d.y] || d.y + '         '} ${d.path}`, 'out'));
    }
    if (untracked.length) {
      out.push(L('', 'out'), L('Untracked files:', 'warn'));
      for (const d of untracked) out.push(L(`  ${d.path}`, 'out'));
    }
    if (!staged.length && !unstaged.length && !untracked.length) {
      out.push(L('', 'out'), L('nothing to commit, working tree clean', 'ok'));
    }
    return out;
  }

  async function worktreeMap(repo) {
    const index = await loadIndex(repo);
    const indexSet = new Set(index.map((e) => e.path));
    const work = worktreeFiles(repo);
    const ignored = await ignoredSet(repo, work.map((w) => w.rel));
    const out = [];
    for (const w of work) {
      if (!indexSet.has(w.rel) && ignored.has(w.rel)) continue;
      const text = getText(w.abs) || '';
      out.push({ path: w.rel, oid: await blobOid(enc.encode(text), false), abs: w.abs, text });
    }
    return out;
  }

  async function collectAddPaths(repo, cwd, args) {
    const all = args.includes('-A') || args.includes('--all');
    const rootPrefix = repo.root === '/' ? '/' : repo.root + '/';
    const specs = args.filter((a) => !a.startsWith('-'));
    if (!specs.length) specs.push('.');
    const files = new Map();
    const addAbs = (abs) => {
      if (abs === repo.git || abs.startsWith(repo.git + '/')) return;
      if (OS.fs.files[abs] != null) files.set(abs, relTo(repo.root, abs));
      else if (OS.fs.dirs.includes(abs)) {
        const pre = abs === '/' ? '/' : abs + '/';
        for (const f of Object.keys(OS.fs.files)) {
          if (!f.startsWith(pre)) continue;
          if (f === repo.git || f.startsWith(repo.git + '/')) continue;
          if (normalizePath(f, '/') !== f) continue;
          files.set(f, relTo(repo.root, f));
        }
      }
    };
    for (const spec of specs) {
      const abs = normalizePath(spec, cwd);
      if (!abs.startsWith(rootPrefix) && abs !== repo.root) {
        throw new Error(`pathspec '${spec}' is outside repository at ${repo.root}`);
      }
      if (!exists(abs)) {
        if (all) continue;
        throw new Error(`pathspec '${spec}' did not match any files`);
      }
      addAbs(abs);
    }
    return { files, all };
  }

  async function cmdAdd(repo, tokens, sh) {
    const { files, all } = await collectAddPaths(repo, sh.cwd, tokens.slice(2));
    const force = tokens.includes('-f') || tokens.includes('--force');
    const ignored = await ignoredSet(repo, [...files.values()]);
    if (ignored.size && !force) {
      // git refuses a path that is itself ignored, but silently skips ignored
      // files found inside an added directory.
      const prefix = repo.root === '/' ? '/' : repo.root + '/';
      const specs = tokens.slice(2).filter((a) => !a.startsWith('-') && a !== '.');
      const specRels = [];
      for (const spec of specs) {
        const abs = normalizePath(spec, sh.cwd);
        if (abs.startsWith(prefix)) specRels.push(abs.slice(prefix.length));
      }
      const specIgnored = await ignoredSet(repo, specRels);
      if (specIgnored.size) {
        return [L('The following paths are ignored by .gitignore:', 'err'),
          ...[...specIgnored].sort().map((r) => L(`  ${r}`, 'err')),
          L('Use git add -f to add them anyway.', 'dim')];
      }
      for (const [abs, rel] of [...files]) if (ignored.has(rel)) files.delete(abs);
    }
    const index = await loadIndex(repo);
    const map = new Map(index.map((e) => [e.path, e]));
    if (all) map.clear();
    let count = 0;
    for (const [abs, rel] of files) {
      const text = getText(abs) || '';
      const bytes = enc.encode(text);
      const oid = await blobOid(enc.encode(text), true, repo);
      map.set(rel, {
        path: rel,
        mode: 0o100644,
        oid,
        size: bytes.length,
        mtime: Math.floor((OS.fs.files[abs].updated || Date.now()) / 1000),
      });
      count += 1;
    }
    const entries = [...map.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    await saveIndex(repo, entries);
    if (!count) return [L('git add: nothing to add', 'dim')];
    return [L(`added ${count} file${count === 1 ? '' : 's'} to the index (${entries.length} tracked)`, 'ok')];
  }

  async function cmdCommit(repo, tokens, sh) {
    const index = await loadIndex(repo);
    if (!index.length) return [L('nothing to commit (create/copy files and use "git add" to track)', 'warn')];
    let msg = '';
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i] === '-m' || tokens[i] === '--message') {
        msg = tokens[i + 1] || '';
        i += 1;
      } else if (tokens[i].startsWith('-m')) {
        msg = tokens[i].slice(2);
      }
    }
    if (!msg.trim()) return [L('Aborting commit due to empty commit message (use -m "message")', 'err')];
    if (!msg.endsWith('\n')) msg += '\n';
    const tree = await buildTrees(repo, index);
    const head = readHead(repo);
    const parents = head.oid ? [head.oid] : [];
    const now = Math.floor(Date.now() / 1000);
    const ident = `root <root@qminsky.local> ${now} +0000`;
    const parts = [];
    for (let k = 0; k < 20; k++) parts.push(parseInt(tree.slice(2 * k, 2 * k + 2), 16));
    parts.push(be32(parents.length));
    for (const p of parents) for (let k = 0; k < 20; k++) parts.push(parseInt(p.slice(2 * k, 2 * k + 2), 16));
    const ab = enc.encode(ident);
    parts.push(be32(ab.length), ab);
    parts.push(be32(ab.length), ab);
    const mb = enc.encode(msg);
    parts.push(be32(mb.length), mb);
    const rep = await invoke('commit_main', cat(...parts));
    if (!rep.objects.length) return [L('git: kernel produced no commit', 'err')];
    const { oid, body } = rep.objects[0];
    putObject(repo, oid, makeCanon('commit', body));
    let branch = head.branch;
    let refPath = head.refPath;
    if (!refPath) {
      branch = 'master';
      refPath = join(repo.git, 'refs/heads/master');
    }
    writeRef(repo, refPath, oid);
    return [
      L(`[${branch} ${oid.slice(0, 7)}] ${msg.trim().split('\n')[0]}`, 'ok'),
      L(` ${index.length} file${index.length === 1 ? '' : 's'} in tree ${tree.slice(0, 7)}`, 'dim'),
    ];
  }

  function parseIdent(line) {
    const m = /^(.*?)\s*<([^>]*)>\s*(\d+)?\s*([+-]\d{4})?$/.exec(line || '');
    if (!m) return { name: line || '', email: '', when: null };
    return { name: m[1], email: m[2], when: m[3] ? Number(m[3]) : null };
  }

  function fmtDate(epoch) {
    if (!epoch) return 'unknown';
    const d = new Date(epoch * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
           `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`;
  }

  async function commitParents(repo, oid) {
    const canon = getObject(repo, oid);
    const body = objBody(canon);
    if (!body || objType(canon) !== 'commit') return null;
    const parsed = await invoke('parse_commit_main', body);
    return parsed.commits.length ? parsed.commits[0].parents : [];
  }

  async function resolveRev(repo, rev) {
    if (!rev) {
      const head = readHead(repo);
      return head.oid;
    }
    // revision suffixes: ~N walks first parents, ^N picks the N-th parent
    const suf = rev.match(/^(.*?)((?:[\^~]\d*)+)$/);
    if (suf && suf[1]) {
      let oid = await resolveRev(repo, suf[1]);
      if (!oid) return null;
      for (const op of (suf[2].match(/[\^~]\d*/g) || [])) {
        const n = op.length > 1 ? parseInt(op.slice(1), 10) : 1;
        if (!Number.isFinite(n) || n < 1) return null;
        if (op[0] === '^') {
          const parents = await commitParents(repo, oid);
          if (!parents || parents.length < n) return null;
          oid = parents[n - 1];
        } else {
          for (let k = 0; k < n; k++) {
            const parents = await commitParents(repo, oid);
            if (!parents || !parents.length) return null;
            oid = parents[0];
          }
        }
      }
      return oid;
    }
    const clean = rev;
    const head = readHead(repo);
    if (clean === 'HEAD' || clean === '@') return head.oid;
    for (const ref of ['refs/heads/' + clean, 'refs/tags/' + clean, clean]) {
      const txt = (getText(join(repo.git, ref)) || '').trim();
      if (/^[0-9a-f]{40}$/.test(txt)) return txt;
    }
    if (/^[0-9a-f]{4,40}$/i.test(clean)) {
      const dir = join(repo.git, 'objects/' + clean.slice(0, 2));
      if (OS.fs.dirs.includes(dir)) {
        const pre = clean.slice(2).toLowerCase();
        for (const f of Object.keys(OS.fs.files)) {
          if (!f.startsWith(dir + '/')) continue;
          if (f.slice(dir.length + 1).toLowerCase().startsWith(pre)) return clean.slice(0, 2) + f.slice(dir.length + 1);
        }
      }
    }
    return null;
  }

  async function cmdLog(repo, tokens, sh) {
    const oneline = tokens.includes('--oneline');
    const revArg = tokens.slice(2).find((t) => !t.startsWith('-'));
    let oid = await resolveRev(repo, revArg);
    if (!oid) return [L(`fatal: your current branch '${readHead(repo).branch || 'HEAD'}' does not have any commits yet`, 'err')];
    const out = [];
    let n = 0;
    while (oid && n < 50) {
      const canon = getObject(repo, oid);
      const obj = objBody(canon);
      if (!obj || objType(canon) !== 'commit') break;
      const rep = await invoke('parse_commit_main', obj);
      if (!rep.commits.length) break;
      const c = rep.commits[0];
      const id = parseIdent(c.committer || c.author);
      if (oneline) {
        const subject = c.message.split('\n')[0];
        out.push(L(`${oid.slice(0, 7)} ${subject}`, 'out'));
      } else {
        if (out.length) out.push(L('', 'out'));
        out.push(L(`commit ${oid}`, 'warn'));
        if (c.parents.length > 1) out.push(L(`Merge: ${c.parents.map((p) => p.slice(0, 7)).join(' ')}`, 'dim'));
        out.push(L(`Author: ${parseIdent(c.author).name} <${parseIdent(c.author).email}>`, 'out'));
        out.push(L(`Date:   ${fmtDate(id.when)}`, 'out'));
        out.push(L('', 'out'));
        for (const line of c.message.replace(/\n$/, '').split('\n')) out.push(L(`    ${line}`, 'out'));
      }
      oid = c.parents[0];
      n += 1;
    }
    if (!out.length) out.push(L('git log: no commits', 'dim'));
    return out;
  }

  async function cmdShow(repo, tokens, sh) {
    const rev = tokens.slice(2).find((t) => !t.startsWith('-'));
    const oid = await resolveRev(repo, rev || 'HEAD');
    if (!oid) return [L('fatal: bad revision', 'err')];
    const peeled = await peelOid(repo, oid);
    const canon = getObject(repo, peeled);
    const obj = objBody(canon);
    if (!obj || objType(canon) !== 'commit') return [L(`fatal: ${rev || 'HEAD'} is not a commit`, 'err')];
    const rep = await invoke('parse_commit_main', obj);
    const c = rep.commits[0];
    const who = parseIdent(c.author);
    const out = [
      L(`commit ${peeled}`, 'warn'),
      L(`Author: ${who.name} <${who.email}>`, 'out'),
      L(`Date:   ${fmtDate(who.when)}`, 'out'),
      L('', 'out'),
    ];
    for (const line of c.message.replace(/\n$/, '').split('\n')) out.push(L(`    ${line}`, 'out'));
    const parent = c.parents[0] ? await treeFilesAt(repo, c.parents[0]) : [];
    const tree = await readTreeFiles(repo, peeled);
    const stat = tokens.includes('--stat');
    const diff = await renderDiff(repo, parent, tree, { stat });
    if (diff.length) out.push(L('', 'out'), ...diff);
    return out;
  }

  async function cmdLsFiles(repo, tokens, sh) {
    const index = await loadIndex(repo);
    if (!index.length) return [L('', 'dim')];
    if (tokens.includes('-s') || tokens.includes('--stage')) {
      return index.map((e) => L(`${(e.mode & 0o777777).toString(8)} ${e.oid} ${0}\t${e.path}`, 'out'));
    }
    return index.map((e) => L(e.path, 'out'));
  }

  async function cmdCatFile(repo, tokens, sh) {
    const args = tokens.slice(2).filter((t) => !t.startsWith('-'));
    let spec = args[0] || 'HEAD';
    let pathPart = null;
    const ci = spec.indexOf(':');
    if (ci >= 0) {
      pathPart = spec.slice(ci + 1);
      spec = spec.slice(0, ci) || 'HEAD';
    }
    let oid = await resolveRev(repo, spec);
    if (!oid) return [L(`fatal: bad revision '${spec}'`, 'err')];
    if (pathPart != null) {
      const files = await readTreeFiles(repo, oid);
      const hit = files.find((f) => f.path === pathPart);
      if (!hit) return [L(`fatal: path '${pathPart}' does not exist in '${spec}'`, 'err')];
      oid = hit.oid;
    }
    const canon = getObject(repo, oid);
    if (!canon) return [L(`fatal: Not a valid object name ${args[0] || oid}`, 'err')];
    const type = objType(canon);
    if (tokens.includes('-t')) return [L(type, 'out')];
    const body = objBody(canon);
    if (type === 'commit') {
      const parsed = await invoke('parse_commit_main', body);
      if (!parsed.commits.length) return [L('fatal: bad commit', 'err')];
      const c = parsed.commits[0];
      const out = [L(`tree ${c.tree}`, 'dim')];
      for (const p of c.parents) out.push(L(`parent ${p}`, 'dim'));
      out.push(L(`author ${c.author}`, 'dim'), L(`committer ${c.committer}`, 'dim'), L('', 'out'));
      for (const line of c.message.split('\n')) out.push(L(line, 'out'));
      return out;
    }
    if (type === 'tree') {
      const rep = await invoke('tree_list_main', body);
      return rep.tree.map((e) => L(`${e.mode} ${e.mode === '40000' ? 'tree' : 'blob'} ${e.oid}\t${e.name}`, 'out'));
    }
    if (type === 'blob' || type === 'tag') {
      const text = dec.decode(body);
      return text.replace(/\n$/, '').split('\n').map((l) => L(l, type === 'tag' ? 'dim' : 'out'));
    }
    return [L(`<${type} ${body.length} bytes>`, 'dim')];
  }

  async function cmdLsTree(repo, tokens, sh) {
    const rev = tokens.slice(2).find((t) => !t.startsWith('-'));
    const oid = await resolveRev(repo, rev || 'HEAD');
    if (!oid) return [L('fatal: bad revision', 'err')];
    const canon = getObject(repo, oid);
    if (!canon) return [L('fatal: not a tree object', 'err')];
    let type = objType(canon);
    let body = objBody(canon);
    if (type === 'commit') {
      const parsed = await invoke('parse_commit_main', body);
      if (!parsed.commits.length) return [L('fatal: bad commit', 'err')];
      const tc = getObject(repo, parsed.commits[0].tree);
      type = objType(tc);
      body = objBody(tc);
    }
    if (type !== 'tree') return [L(`${oid} is not a tree object`, 'err')];
    const rep = await invoke('tree_list_main', body);
    if (!rep.tree.length) return [L('', 'dim')];
    return rep.tree.map((e) => {
      const t = e.mode === '40000' ? 'tree' : 'blob';
      return L(`${e.mode.padStart(6, '0')} ${t} ${e.oid}\t${e.name}`, 'out');
    });
  }

  async function cmdRevParse(repo, tokens, sh) {
    const rev = tokens.slice(2).find((t) => !t.startsWith('-'));
    const oid = await resolveRev(repo, rev || 'HEAD');
    if (!oid) return [L(`fatal: ambiguous argument '${rev || 'HEAD'}': unknown revision`, 'err')];
    return [L(oid, 'out')];
  }

  function helpLines() {
    return [
      L('usage: git <command> [args]', 'ok'),
      L('  init [path]              create an empty repository'),
      L('  status                   HEAD / index / working tree'),
      L('  add [-A|-f] <path>...    hash files into the index (.gitignore aware)'),
      L('  rm [-r] [--cached] <p>   stage a deletion (and delete the file)'),
      L('  commit -m "msg"          write tree/commit objects and move the branch'),
      L('  branch [-d] [name]       list/create/delete branches'),
      L('  checkout <b> | -b <b>    switch branches or create one'),
      L('  switch [-c] <b>          alias for checkout'),
      L('  merge <branch>           fast-forward merge only'),
      L('  tag [-a] [-m msg] [rev]  list/create/delete tags'),
      L('  log [--oneline] [rev]    walk commits from HEAD'),
      L('  show [--stat] [rev]      show one commit and its diff'),
      L('  diff [--stat|--cached|--name-status] [rev]'),
      L('  ls-files [-s]            list the index'),
      L('  ls-tree [rev]            list a tree object'),
      L('  cat-file -p <oid>        print an object'),
      L('  rev-parse <rev>          resolve HEAD / branch / tag / object id'),
      L('', 'out'),
      L('kernel: git_svl.wasm (SVL: SHA-1, tree/commit/index serialization, status)', 'dim'),
      L('host:   VFS object store (base64), refs, identity, rendering', 'dim'),
    ];
  }

  // ------------------------------------------------------------- branches
  async function cmdBranch(repo, tokens, sh) {
    const args = tokens.slice(2);
    if (args.includes('-d') || args.includes('-D')) {
      const name = args.find((a) => !a.startsWith('-'));
      if (!name) return [L('usage: git branch -d <name>', 'warn')];
      if (!listHeads(repo).includes(name)) return [L(`error: branch '${name}' not found.`, 'err')];
      if (readHead(repo).branch === name) return [L(`error: cannot delete branch '${name}' checked out at '${repo.root}'`, 'err')];
      rmAt(headRefPath(repo, name));
      return [L(`Deleted branch ${name}.`, 'ok')];
    }
    const create = args.find((a) => !a.startsWith('-'));
    if (!create) {
      const heads = listHeads(repo);
      const cur = readHead(repo).branch;
      if (!heads.length) return [L('(no branches yet — make a commit)', 'dim')];
      return heads.map((name) => {
        const oid = (getText(headRefPath(repo, name)) || '').trim();
        return L(`${name === cur ? '*' : ' '} ${name} ${oid.slice(0, 7)}`, name === cur ? 'ok' : 'out');
      });
    }
    if (!validBranchName(create)) return [L(`fatal: '${create}' is not a valid branch name`, 'err')];
    if (listHeads(repo).includes(create)) return [L(`fatal: a branch named '${create}' already exists`, 'err')];
    const startRev = args[1] && !args[1].startsWith('-') ? args[1] : null;
    const start = await resolveRev(repo, startRev || 'HEAD');
    if (!start) return [L('fatal: not a valid object name: ' + (startRev || 'HEAD'), 'err')];
    writeRef(repo, headRefPath(repo, create), start);
    return [L(`created branch ${create} at ${start.slice(0, 7)}`, 'ok')];
  }

  async function switchToCommit(repo, name, commitOid) {
    const head = readHead(repo);
    if (commitOid && name === head.branch) return { lines: [L(`Already on '${name}'`, 'dim')] };
    const st = await computeStatus(repo);
    const dirty = st.diffs.filter((d) => d.x !== '?' || d.y !== '?');
    if (dirty.length) {
      return { error: `Your local changes to ${dirty.map((d) => d.path).slice(0, 3).join(', ')} would be overwritten by checkout. Commit or discard them first.` };
    }
    await applyCommitToWorktree(repo, commitOid);
    if (name != null) putText(join(repo.git, 'HEAD'), `ref: refs/heads/${name}\n`);
    else if (commitOid) putText(join(repo.git, 'HEAD'), commitOid + '\n');
    return { lines: [L(name != null ? `Switched to branch '${name}'` : `HEAD is now at ${commitOid.slice(0, 7)} (detached)`, 'ok')] };
  }

  async function cmdCheckout(repo, tokens, sh, createFlag) {
    const args = tokens.slice(2);
    if (args[0] === '-b' || args[0] === '-B' || args[0] === '-c' || args[0] === '-C') {
      const name = args[1];
      if (!name) return [L('usage: git checkout -b <name> [start]', 'warn')];
      if (!validBranchName(name)) return [L(`fatal: '${name}' is not a valid branch name`, 'err')];
      const exists = listHeads(repo).includes(name);
      if (exists && args[0] !== '-B' && args[0] !== '-C') {
        return [L(`fatal: a branch named '${name}' already exists`, 'err')];
      }
      const start = await resolveRev(repo, args[2] || 'HEAD');
      if (!start && args[2]) return [L(`fatal: '${args[2]}' is not a valid start point`, 'err')];
      const r = await switchToCommit(repo, null, start || null);
      if (r.error) return [L(r.error, 'err')];
      if (start) writeRef(repo, headRefPath(repo, name), start);
      putText(join(repo.git, 'HEAD'), `ref: refs/heads/${name}\n`);
      return [L(`Switched to a new branch '${name}'`, 'ok')];
    }
    const name = args.find((a) => !a.startsWith('-'));
    if (!name) return [L('usage: git checkout <branch|commit> | git checkout -b <name> [start]', 'warn')];
    if (listHeads(repo).includes(name)) {
      const oid = (getText(headRefPath(repo, name)) || '').trim();
      if (!/^[0-9a-f]{40}$/.test(oid)) return [L(`fatal: branch '${name}' has no commits`, 'err')];
      const r = await switchToCommit(repo, name, oid);
      return r.error ? [L(r.error, 'err')] : r.lines;
    }
    const oid = await resolveRev(repo, name);
    if (!oid) return [L(`error: pathspec '${name}' did not match any file(s) known to git`, 'err')];
    const commit = await peelOid(repo, oid);
    const r = await switchToCommit(repo, null, commit);
    return r.error ? [L(r.error, 'err')] : r.lines;
  }

  async function cmdMerge(repo, tokens, sh) {
    const name = tokens.slice(2).find((a) => !a.startsWith('-'));
    if (!name) return [L('usage: git merge <branch>', 'warn')];
    const target = await resolveRev(repo, name);
    if (!target) return [L(`merge: ${name} - not something we can merge`, 'err')];
    const commit = await peelOid(repo, target);
    const head = readHead(repo);
    if (!head.oid) return [L('fatal: no commit on the current branch to merge into', 'err')];
    if (commit === head.oid) return [L('Already up to date.', 'dim')];
    if (!(await isAncestor(repo, head.oid, commit))) {
      return [
        L(`merge: ${name} is not a fast-forward from ${head.branch || 'HEAD'}`, 'err'),
        L('  only fast-forward merges are supported (three-way merge is not implemented)', 'dim'),
      ];
    }
    const st = await computeStatus(repo);
    const dirty = st.diffs.filter((d) => d.x !== '?' || d.y !== '?');
    if (dirty.length) return [L('error: local changes would be overwritten by merge', 'err')];
    const count = (await readTreeFiles(repo, commit)).length;
    await applyCommitToWorktree(repo, commit);
    writeRef(repo, head.refPath || join(repo.git, 'refs/heads/master'), commit);
    return [L(`Fast-forward to ${commit.slice(0, 7)} (${count} file${count === 1 ? '' : 's'})`, 'ok')];
  }

  // ----------------------------------------------------------------- tags
  async function cmdTag(repo, tokens, sh) {
    const args = tokens.slice(2);
    if (args.includes('-d')) {
      const name = args.filter((a) => a !== '-d').find((a) => !a.startsWith('-'));
      const path = join(repo.git, 'refs/tags/' + name);
      if (!name || getText(path) == null) return [L(`error: tag '${name}' not found.`, 'err')];
      rmAt(path);
      return [L(`Deleted tag '${name}'`, 'ok')];
    }
    const positional = [];
    let msg = null;
    let annotated = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-a' || a === '-m' || a === '-am' || a === '--annotate' || a === '--message') annotated = true;
      if (a === '-m' || a === '--message') { msg = args[i + 1] || ''; i += 1; continue; }
      if (a.startsWith('-m')) { msg = a.slice(2); continue; }
      if (!a.startsWith('-')) positional.push(a);
    }
    if (!positional.length) {
      const dir = join(repo.git, 'refs/tags');
      const pre = dir + '/';
      const names = Object.keys(OS.fs.files).filter((p) => p.startsWith(pre)).map((p) => p.slice(pre.length)).sort();
      if (!names.length) return [L('(no tags)', 'dim')];
      return names.map((n) => L(n, 'out'));
    }
    const name = positional[0];
    const rev = positional[1] || 'HEAD';
    const force = args.includes('-f') || args.includes('--force');
    if (!force && getText(join(repo.git, 'refs/tags/' + name)) != null) {
      return [L(`fatal: tag '${name}' already exists`, 'err')];
    }
    if (!/^[A-Za-z0-9._\/-]+$/.test(name)) return [L(`fatal: '${name}' is not a valid tag name`, 'err')];
    const target = await resolveRev(repo, rev);
    if (!target) return [L(`fatal: failed to resolve '${rev}' as a valid ref`, 'err')];
    if (msg == null && !annotated) {
      writeRef(repo, join(repo.git, 'refs/tags/' + name), target);
      return [L(`tagged ${rev} as ${name}`, 'ok')];
    }
    if (msg == null) msg = name;
    if (!msg.endsWith('\n')) msg += '\n';
    const now = Math.floor(Date.now() / 1000);
    const ident = `root <root@qminsky.local> ${now} +0000`;
    const canon = getObject(repo, target);
    const tsel = objType(canon) === 'tree' ? 2 : objType(canon) === 'blob' ? 3 : 1;
    const parts = [];
    for (let k = 0; k < 20; k++) parts.push(parseInt(target.slice(2 * k, 2 * k + 2), 16));
    parts.push([tsel]);
    const nb = enc.encode(name);
    const ib = enc.encode(ident);
    const mb = enc.encode(msg);
    parts.push(be32(nb.length), nb, be32(ib.length), ib, be32(mb.length), mb);
    const rep = await invoke('tag_main', cat(...parts));
    if (!rep.objects.length) return [L('git: kernel produced no tag', 'err')];
    putObject(repo, rep.objects[0].oid, makeCanon('tag', rep.objects[0].body));
    writeRef(repo, join(repo.git, 'refs/tags/' + name), rep.objects[0].oid);
    return [L(`tagged ${rev} as ${name} (annotated ${rep.objects[0].oid.slice(0, 7)})`, 'ok')];
  }

  // -------------------------------------------------------------- git rm
  async function cmdRm(repo, tokens, sh) {
    const args = tokens.slice(2);
    const cached = args.includes('--cached');
    const recursive = args.includes('-r') || args.includes('-rf') || args.includes('-fr');
    const specs = args.filter((a) => !a.startsWith('-'));
    if (!specs.length) return [L('usage: git rm [-r] [--cached] <path>...', 'warn')];
    const index = await loadIndex(repo);
    const map = new Map(index.map((e) => [e.path, e]));
    const out = [];
    for (const spec of specs) {
      const abs = normalizePath(spec, sh.cwd);
      const prefix = repo.root === '/' ? '/' : repo.root + '/';
      if (!abs.startsWith(prefix) && abs !== repo.root) return [L(`fatal: '${spec}' is outside repository`, 'err')];
      const rel = relTo(repo.root, abs);
      const exact = map.has(rel);
      const under = [...map.keys()].filter((p) => p.startsWith(rel + '/'));
      if (!exact && !under.length) return [L(`fatal: pathspec '${spec}' did not match any files`, 'err')];
      if (!exact && under.length && !recursive) {
        return [L(`fatal: not removing '${spec}' recursively without -r`, 'err')];
      }
      const targets = exact ? [rel] : under;
      for (const p of targets) map.delete(p);
      if (!cached) {
        for (const p of targets) {
          const fileAbs = absOf(repo.root, p);
          rmAt(fileAbs);
        }
      }
      for (const p of targets) out.push(L(`rm '${p}'`, 'out'));
    }
    await saveIndex(repo, [...map.values()].sort((a, b) => (a.path < b.path ? -1 : 1)));
    return out;
  }

  // ----------------------------------------------------------------- diff
  function formatHunks(ops, context) {
    const out = [];
    const oldAt = [];
    const newAt = [];
    let o = 1;
    let n = 1;
    for (const op of ops) {
      oldAt.push(o);
      newAt.push(n);
      if (op.kind === ' ') { o += 1; n += 1; }
      else if (op.kind === '-') o += 1;
      else if (op.kind === '+') n += 1;
    }
    const changes = [];
    ops.forEach((op, i) => { if (op.kind !== ' ') changes.push(i); });
    let gs = -1;
    let ge = -1;
    const flush = () => {
      if (gs < 0) return;
      let oldCount = 0;
      let newCount = 0;
      for (let i = gs; i < ge; i++) {
        if (ops[i].kind === ' ' || ops[i].kind === '-') oldCount += 1;
        if (ops[i].kind === ' ' || ops[i].kind === '+') newCount += 1;
      }
      let oldStart = oldAt[gs];
      let newStart = newAt[gs];
      if (oldCount === 0) oldStart -= 1;
      if (newCount === 0) newStart -= 1;
      const oRange = oldCount === 1 ? `${oldStart}` : `${oldStart},${oldCount}`;
      const nRange = newCount === 1 ? `${newStart}` : `${newStart},${newCount}`;
      out.push(L(`@@ -${oRange} +${nRange} @@`, 'dim'));
      for (let i = gs; i < ge; i++) {
        const op = ops[i];
        out.push(L(op.kind + op.text, op.kind === '+' ? 'ok' : op.kind === '-' ? 'err' : 'out'));
      }
      gs = -1;
      ge = -1;
    };
    for (const idx of changes) {
      if (gs < 0) {
        gs = Math.max(0, idx - context);
        ge = Math.min(ops.length, idx + context + 1);
      } else if (idx - context <= ge) {
        ge = Math.min(ops.length, idx + context + 1);
      } else {
        flush();
        gs = Math.max(0, idx - context);
        ge = Math.min(ops.length, idx + context + 1);
      }
    }
    flush();
    return out;
  }

  async function renderDiff(repo, left, right, opts) {
    const leftMap = new Map(left.map((e) => [e.path, e]));
    const rightMap = new Map(right.map((e) => [e.path, e]));
    const paths = [...new Set([...leftMap.keys(), ...rightMap.keys()])].sort().filter((p) => {
      if (!opts.paths || !opts.paths.length) return true;
      return opts.paths.some((s) => p === s || p.startsWith(s.replace(/\/$/, '') + '/'));
    });
    const changes = [];
    for (const p of paths) {
      const a = leftMap.get(p);
      const b = rightMap.get(p);
      if (!a && !b) continue;
      if (!a) changes.push({ path: p, type: 'A', a: null, b });
      else if (!b) changes.push({ path: p, type: 'D', a, b: null });
      else if (a.oid !== b.oid) changes.push({ path: p, type: 'M', a, b });
    }
    if (!changes.length) return [];
    if (opts.nameOnly) return changes.map((c) => L(c.path, 'out'));
    if (opts.nameStatus) return changes.map((c) => L(`${c.type}\\t${c.path}`, 'out'));

    if (opts.stat) {
      const out = [];
      let totalIns = 0;
      let totalDel = 0;
      let widest = 0;
      const rows = [];
      for (const c of changes) {
        const d = await diffBlobOps(repo, c.a, c.b);
        if (d.binary) { rows.push({ path: c.path, text: 'Bin' }); continue; }
        const ins = d.ops.filter((o) => o.kind === '+').length;
        const del = d.ops.filter((o) => o.kind === '-').length;
        totalIns += ins;
        totalDel += del;
        widest = Math.max(widest, c.path.length);
        const marks = '+'.repeat(Math.min(ins, 40)) + '-'.repeat(Math.min(del, 40));
        rows.push({ path: c.path, text: `${ins + del} ${marks}` });
      }
      for (const r of rows) out.push(L(` ${r.path.padEnd(widest)} | ${r.text}`, 'out'));
      const bits = [`${changes.length} file${changes.length === 1 ? '' : 's'} changed`];
      if (totalIns) bits.push(`${totalIns} insertion${totalIns === 1 ? '' : 's'}(+)`);
      if (totalDel) bits.push(`${totalDel} deletion${totalDel === 1 ? '' : 's'}(-)`);
      out.push(L('', 'out'), L(` ${bits.join(', ')}`, 'dim'));
      return out;
    }

    const out = [];
    for (const c of changes) {
      const d = await diffBlobOps(repo, c.a, c.b);
      out.push(L(`diff --git a/${c.path} b/${c.path}`, 'dim'));
      const aid = c.a ? c.a.oid.slice(0, 7) : '0000000';
      const bid = c.b ? c.b.oid.slice(0, 7) : '0000000';
      const mm = (c.b || c.a).mode || 0o100644;
      const mode = mm.toString(8).padStart(6, '0');
      out.push(L(`index ${aid}..${bid} ${mode}`, 'dim'));
      out.push(L(c.a ? `--- a/${c.path}` : '--- /dev/null', 'dim'));
      out.push(L(c.b ? `+++ b/${c.path}` : '+++ /dev/null', 'dim'));
      if (d.binary) {
        out.push(L(`Binary files ${c.a ? 'a/' + c.path : '/dev/null'} and ${c.b ? 'b/' + c.path : '/dev/null'} differ`, 'warn'));
        continue;
      }
      if (d.meta && d.meta.fallback) out.push(L(`diff: ${d.meta.old}x${d.meta.new} lines, using whole-file replacement`, 'dim'));
      out.push(...formatHunks(d.ops, 3));
    }
    return out;
  }

  async function treeFilesAt(repo, rev) {
    const oid = await resolveRev(repo, rev || 'HEAD');
    if (!oid) throw new Error(`bad revision '${rev || 'HEAD'}'`);
    const commit = await peelOid(repo, oid);
    return await readTreeFiles(repo, commit);
  }

  async function cmdDiff(repo, tokens, sh) {
    const args = tokens.slice(2);
    let stat = false;
    let nameStatus = false;
    let nameOnly = false;
    let cached = false;
    const revs = [];
    const paths = [];
    let after = false;
    for (const a of args) {
      if (after) { paths.push(a); continue; }
      if (a === '--') { after = true; continue; }
      if (a === '--stat') stat = true;
      else if (a === '--name-status') nameStatus = true;
      else if (a === '--name-only') nameOnly = true;
      else if (a === '--cached' || a === '--staged') cached = true;
      else if (!a.startsWith('-')) revs.push(a);
    }
    let left;
    let right;
    if (revs.length >= 2) {
      left = await treeFilesAt(repo, revs[0]);
      right = await treeFilesAt(repo, revs[1]);
    } else if (cached) {
      left = revs.length ? await treeFilesAt(repo, revs[0]) : (readHead(repo).oid ? await treeFilesAt(repo, 'HEAD') : []);
      right = await loadIndex(repo);
    } else if (revs.length) {
      left = await treeFilesAt(repo, revs[0]);
      right = await worktreeMap(repo);
    } else {
      left = await loadIndex(repo);
      right = await worktreeMap(repo);
    }
    if (paths.length) {
      const prefix = repo.root === '/' ? '/' : repo.root + '/';
      const rels = [];
      for (const p of paths) {
        const abs = normalizePath(p, sh.cwd);
        rels.push(abs === repo.root ? '' : abs.startsWith(prefix) ? abs.slice(prefix.length) : p);
      }
      return renderDiff(repo, left, right, { paths: rels.filter(Boolean), stat, nameStatus, nameOnly });
    }
    return renderDiff(repo, left, right, { stat, nameStatus, nameOnly });
  }

  async function dispatch(tokens, sh) {
    const sub = tokens[1] || 'help';
    if (sub === 'help' || sub === '--help' || sub === '-h') return helpLines();
    if (sub === 'init') return cmdInit(tokens, sh);
    const repo = requireRepo(sh);
    switch (sub) {
      case 'status': return cmdStatus(repo, tokens, sh);
      case 'add': return cmdAdd(repo, tokens, sh);
      case 'rm': return cmdRm(repo, tokens, sh);
      case 'branch': return cmdBranch(repo, tokens, sh);
      case 'checkout': return cmdCheckout(repo, tokens, sh);
      case 'switch': return cmdCheckout(repo, tokens, sh);
      case 'merge': return cmdMerge(repo, tokens, sh);
      case 'tag': return cmdTag(repo, tokens, sh);
      case 'diff': return cmdDiff(repo, tokens, sh);
      case 'commit': return cmdCommit(repo, tokens, sh);
      case 'log': return cmdLog(repo, tokens, sh);
      case 'show': return cmdShow(repo, tokens, sh);
      case 'ls-files': return cmdLsFiles(repo, tokens, sh);
      case 'cat-file': return cmdCatFile(repo, tokens, sh);
      case 'ls-tree': return cmdLsTree(repo, tokens, sh);
      case 'rev-parse': return cmdRevParse(repo, tokens, sh);
      default:
        return [L(`git: '${sub}' is not a git command. See 'git help'.`, 'err')];
    }
  }

  async function run(tokens, sh) {
    try {
      const out = await dispatch(tokens, sh);
      for (const line of out) sh.printLine(line.text, line.cls || 'out');
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      sh.printLine(err && err.git ? `fatal: ${msg}` : `git: ${msg}`, 'err');
      if (!err || !err.git) console.warn('qminsky git:', err);
    }
  }

  async function selftest() {
    const rep = await invoke('sha1_main', enc.encode('abc'));
    return dec.decode(rep.texts[0] || new Uint8Array());
  }

  // Standalone `diff a b` in the shell: the kernel computes the line ops, the
  // host formats them as a unified diff.
  async function diffFiles(aText, bText, aLabel, bLabel, opts) {
    const ab = enc.encode(String(aText));
    const bb = enc.encode(String(bText));
    const rep = await invoke('diff_main', cat(be32(ab.length), ab, be32(bb.length), bb));
    const ops = rep.dlines.map(([kind, bytes]) => ({ kind, text: dec.decode(bytes) }));
    const out = [];
    if (opts && opts.stat) {
      const ins = ops.filter((o) => o.kind === '+').length;
      const del = ops.filter((o) => o.kind === '-').length;
      out.push(L(` ${aLabel} -> ${bLabel} | ${ins + del} ${'+'.repeat(Math.min(ins, 40))}${'-'.repeat(Math.min(del, 40))}`, 'out'));
      out.push(L(` 1 file changed, ${ins} insertion${ins === 1 ? '' : 's'}(+), ${del} deletion${del === 1 ? '' : 's'}(-)`, 'dim'));
      return out;
    }
    out.push(L(`--- ${aLabel}`, 'dim'), L(`+++ ${bLabel}`, 'dim'));
    if (rep.diff_meta && rep.diff_meta.fallback) {
      out.push(L(`diff: ${rep.diff_meta.old}x${rep.diff_meta.new} lines, using whole-file replacement`, 'dim'));
    }
    if (ops.every((o) => o.kind === ' ')) return [L('(files are identical)', 'dim')];
    out.push(...formatHunks(ops, 3));
    return out;
  }

  global.GitSVL = { run, dispatch, selftest, diffFiles, encode: (s) => enc.encode(s) };
})(window);
