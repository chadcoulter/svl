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
    const r = { objects: [], texts: [], raw: [], errors: [], entries: [], commits: [], tree: [], diffs: [] };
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
    const head = readHead(repo);
    const headFiles = head.oid ? await readTreeFiles(repo, head.oid) : [];
    const index = await loadIndex(repo);
    const work = worktreeFiles(repo);
    const workHashed = [];
    for (const w of work) {
      const text = getText(w.abs) || '';
      workHashed.push({ path: w.rel, oid: await blobOid(enc.encode(text), false) });
    }
    const packMap = (list) => {
      const parts = [be32(list.length)];
      for (const e of list) {
        const p = enc.encode(e.path);
        parts.push(be32(p.length), p);
        for (let k = 0; k < 20; k++) parts.push(parseInt(e.oid.slice(2 * k, 2 * k + 2), 16));
      }
      return cat(...parts);
    };
    const rep = await invoke('status_main', cat(packMap(headFiles), packMap(index), packMap(workHashed)));
    const staged = rep.diffs.filter((d) => d.x !== ' ' && d.x !== '?');
    const unstaged = rep.diffs.filter((d) => d.y !== ' ' && d.x !== '?');
    const untracked = rep.diffs.filter((d) => d.x === '?');

    const out = [L(`On branch ${head.branch || '(detached HEAD)'}`, 'ok')];
    if (!head.oid) out.push(L('', 'out'), L('No commits yet', 'dim'));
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

  async function resolveRev(repo, rev) {
    if (!rev) {
      const head = readHead(repo);
      return head.oid;
    }
    if (rev.endsWith('^')) {
      const base = await resolveRev(repo, rev.slice(0, -1));
      if (!base) return null;
      const canon = getObject(repo, base);
      const body = objBody(canon);
      if (!body || objType(canon) !== 'commit') return null;
      const parsed = await invoke('parse_commit_main', body);
      return parsed.commits.length && parsed.commits[0].parents.length ? parsed.commits[0].parents[0] : null;
    }
    const clean = rev;
    const head = readHead(repo);
    if (clean === 'HEAD' || clean === '@') return head.oid;
    for (const ref of ['refs/heads/' + clean, clean]) {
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
    const canon = getObject(repo, oid);
    const obj = objBody(canon);
    if (!obj) return [L(`fatal: bad object ${oid}`, 'err')];
    if (objType(canon) !== 'commit') return [L(`fatal: ${oid} is not a commit`, 'err')];
    const rep = await invoke('parse_commit_main', obj);
    const c = rep.commits[0];
    const who = parseIdent(c.author);
    const out = [
      L(`commit ${oid}`, 'warn'),
      L(`Author: ${who.name} <${who.email}>`, 'out'),
      L(`Date:   ${fmtDate(who.when)}`, 'out'),
      L('', 'out'),
    ];
    for (const line of c.message.replace(/\n$/, '').split('\n')) out.push(L(`    ${line}`, 'out'));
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
    if (type === 'blob') {
      const text = dec.decode(body);
      return text.replace(/\n$/, '').split('\n').map((l) => L(l, 'out'));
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
      L('  add [-A] <path>...       hash files into the index'),
      L('  commit -m "msg"          write tree/commit objects and move the branch'),
      L('  log [--oneline] [rev]    walk commits from HEAD'),
      L('  show [rev]               show one commit'),
      L('  ls-files [-s]            list the index'),
      L('  ls-tree [rev]            list a tree object'),
      L('  cat-file -p <oid>        print an object'),
      L('  rev-parse <rev>          resolve HEAD / branch / object id'),
      L('', 'out'),
      L('kernel: git_svl.wasm (SVL: SHA-1, tree/commit/index serialization, status)', 'dim'),
      L('host:   VFS object store (base64), refs, identity, rendering', 'dim'),
    ];
  }

  async function dispatch(tokens, sh) {
    const sub = tokens[1] || 'help';
    if (sub === 'help' || sub === '--help' || sub === '-h') return helpLines();
    if (sub === 'init') return cmdInit(tokens, sh);
    const repo = requireRepo(sh);
    switch (sub) {
      case 'status': return cmdStatus(repo, tokens, sh);
      case 'add': return cmdAdd(repo, tokens, sh);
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

  global.GitSVL = { run, dispatch, selftest, encode: (s) => enc.encode(s) };
})(window);
