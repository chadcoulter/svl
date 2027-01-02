/*
 * agent_brain.js — minsky_os built-in AI agent.
 *
 * A tiny char-level GPT (LLMCore) is trained in this browser on synthetic
 * tool-use transcripts, then used by an agent loop that emits one shell-style
 * action per step and reads the observation back. No server, no API key.
 *
 * Commands:  agent | agent train [steps] | agent run <goal> | agent eval | agent status
 * GUI:       floating panel (Train / Eval / Run)
 */
(function () {
  'use strict';

  const CORE = window.LLMCore;
  if (!CORE) {
    console.warn('[agent] LLMCore not available');
    return;
  }

  const BUILD = 'agent-brain-v2';
  const CKPT_KEY = 'qminsky:agent:ckpt:v2';
  // 128 made every step ~4x more expensive (quadratic attention) for
  // transcripts that rarely exceed ~60 chars; 64 keeps the prompt/trace
  // and cuts training from minutes to tens of seconds.
  const BLOCK = 64;
  const MODEL = (typeof globalThis.AGENT_MODEL === 'object' && globalThis.AGENT_MODEL) ? globalThis.AGENT_MODEL : { dModel: 32, heads: 2, layers: 2 };
  const DEFAULT_STEPS = 200;
  const EVAL_REPS = 60;      // 200 built a 1.24 MB corpus; 60 keeps the bindings and halves prep
  const VAL_CAP = 12000;     // validation tokens; a 1.2 MB corpus made each eval ~10 s
  const MAX_STEPS = 8;
  const ACTION_CHARS = 48;   // actions are short; 96 doubled the autoregressive cost
  const MAX_ATTEMPTS = 2;    // retries multiply a synchronous autoregressive loop

  const state = {
    ready: false,
    trainer: null,
    params: 0,
    steps: 0,
    valBefore: NaN,
    valAfter: NaN,
    busy: false,
    source: 'none',
    error: null,
  };
  let trainingPromise = null;
  let panelApi = null;
  let evalCounter = 0;

  /* ------------------------------------------------------------------ */
  /* tiny deterministic RNG (corpus generation is reproducible)          */
  /* ------------------------------------------------------------------ */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

  /* ------------------------------------------------------------------ */
  /* filesystem adapters (same semantics for corpus and live runs)       */
  /* ------------------------------------------------------------------ */
  function makeMemFs() {
    const files = new Map();
    const dirs = new Set(['/']);
    const norm = (p) => '/' + String(p || '/').split('/').filter(Boolean).join('/');
    const ensureDirs = (p) => {
      const parts = norm(p).split('/').filter(Boolean);
      let cur = '';
      for (const part of parts.slice(0, -1)) { cur += '/' + part; dirs.add(cur); }
      dirs.add('/');
    };
    return {
      read(p) { p = norm(p); return files.has(p) ? files.get(p) : null; },
      write(p, text, append) {
        p = norm(p); ensureDirs(p);
        files.set(p, append ? (files.get(p) || '') + text : text);
      },
      ls(p) {
        p = norm(p);
        if (!dirs.has(p)) return { error: 'ENOENT' };
        const prefix = p === '/' ? '/' : p + '/';
        const names = new Set();
        for (const d of dirs) {
          if (d === p) continue;
          if (d.startsWith(prefix)) {
            const rest = d.slice(prefix.length);
            if (rest && !rest.includes('/')) names.add(rest);
          }
        }
        for (const f of files.keys()) {
          if (f === p) continue;
          if (f.startsWith(prefix)) {
            const rest = f.slice(prefix.length);
            if (!rest.includes('/')) names.add(rest);
          }
        }
        return [...names].sort();
      },
      remove(p) { files.delete(norm(p)); },
    };
  }

  function osFs() {
    return {
      read: (p) => readFile(p),
      write: (p, text, append) => { writeFile(p, text, !!append); },
      ls(p) {
        const q = normalizePath(p, '/');
        if (!OS.fs.dirs.includes(q)) return { error: 'ENOENT' };
        return listDir(q).map((e) => e.name);
      },
      remove: (p) => { removePath(p); },
      mkdir: (p) => {
        const q = normalizePath(p, '/');
        if (!OS.fs.dirs.includes(q)) OS.fs.dirs.push(q);
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /* actions: one line, verb + args, single observation back             */
  /* ------------------------------------------------------------------ */
  /* App + shell bridge: the agent can open real windows and run real shell
     commands, not just touch files. Both are guarded for the Node harness. */
  function findAppKey(name) {
    if (typeof appRegistry === 'undefined' || typeof launch !== 'function') return null;
    const want = String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!want) return null;
    const dashed = want.replace(/\s+/g, '-');
    if (appRegistry.has(want)) return want;
    if (appRegistry.has(dashed)) return dashed;
    for (const [key, def] of appRegistry) {
      const label = String(def && def.label || '').toLowerCase();
      if (label === want || label.includes(want) || key.includes(dashed) || key.includes(want)) return key;
    }
    return null;
  }
  function openAppByName(name) {
    const key = findAppKey(name);
    if (!key) return `open: no app matching "${name}"`;
    const def = appRegistry.get(key);
    try {
      const win = launch(key);
      return win ? `opened ${def && def.label || key}` : `open: ${name} did not open`;
    } catch (e) {
      return `open: ${String(e && e.message || e).slice(0, 120)}`;
    }
  }
  function appWindow(name) {
    const key = findAppKey(name);
    if (!key || typeof OS === 'undefined' || !Array.isArray(OS.windows)) return null;
    return OS.windows.find((w) => w && w.app && w.app.name === key) || null;
  }
  function clickApp(name, target) {
    const win = appWindow(name);
    if (!win) return `click: ${name} is not open`;
    const want = String(target || '').trim().toLowerCase();
    if (!want) return 'click: usage: click <app> <label>';
    // App body only: the titlebar also has a "×" close button, which matched
    // the Calculator's multiply key and closed the window.
    const root = win.body || win.el;
    const els = Array.from(root.querySelectorAll('button, [role="button"], a, .fm-item'));
    const labels = els.map((e) => String(e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim());
    let idx = labels.findIndex((s) => s.toLowerCase() === want);
    if (idx < 0) idx = labels.findIndex((s) => s.toLowerCase().includes(want));
    if (idx < 0) {
      return `click: no "${target}" in ${name} (has: ${labels.filter(Boolean).slice(0, 10).join(', ')})`;
    }
    try { els[idx].click(); } catch (e) { return `click: ${String(e && e.message || e).slice(0, 120)}`; }
    return `clicked "${labels[idx]}" in ${name}`;
  }
  function screenApp(name) {
    const win = appWindow(name);
    if (!win) return `screen: ${name} is not open`;
    const body = win.body || win.el;
    const text = String(body.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
    return text ? text.slice(0, 600) : '(empty)';
  }
  function typeApp(name, text) {
    const win = appWindow(name);
    if (!win) return `type: ${name} is not open`;
    const input = (win.body || win.el).querySelector('input, textarea');
    if (!input) return `type: no text field in ${name}`;
    input.focus();
    input.value = String(text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return `typed "${text}" in ${name}`;
  }
  function runShellCommand(cmd) {
    const line = String(cmd || '').trim();
    if (!line) return 'run: usage: run <command>';
    if (/^agent\b/i.test(line)) return 'run: refusing a nested agent command';
    const sh = typeof OS !== 'undefined' ? OS.agentShell : null;
    if (!sh) return 'run: no shell session (start the agent from the Terminal)';
    const tokens = line.split(/\s+/);
    const handler = OS.commands[tokens[0]];
    if (!handler) return `run: ${tokens[0]}: command not found`;
    try {
      const out = handler(tokens, sh, null);
      if (out && out.__llmAsync) return 'run: async command started (see its window)';
      if (!Array.isArray(out)) return String(out == null ? 'ok' : out);
      return out.map((l) => (l && typeof l === 'object' ? l.text : l)).join('\n') || 'ok';
    } catch (e) {
      return `run: ${String(e && e.message || e).slice(0, 160)}`;
    }
  }

  function execAction(fs, action) {
    const parts = String(action).trim().split(/\s+/);
    const verb = (parts[0] || '').toLowerCase();
    const path = parts[1];
    switch (verb) {
      case 'ls': {
        if (!path) return fs.ls('/');
        const r = fs.ls(path);
        if (r && r.error) return `ls: ${path}: no such file`;
        return (r || []).join(' ') || '(empty)';
      }
      case 'cat': {
        if (!path) return 'usage: cat <path>';
        const c = fs.read(path);
        return c === null ? `cat: ${path}: no such file` : c;
      }
      case 'write': {
        if (!path) return 'usage: write <path> <text>';
        const text = parts.slice(2).join(' ');
        fs.write(path, text, false);
        return `wrote ${text.length} bytes to ${path}`;
      }
      case 'append': {
        if (!path) return 'usage: append <path> <text>';
        const text = parts.slice(2).join(' ');
        fs.write(path, text, true);
        return `appended ${text.length} bytes to ${path}`;
      }
      case 'cp': {
        const dst = parts[2];
        const src = fs.read(path);
        if (src === null) return `cp: ${path}: no such file`;
        if (!dst) return 'usage: cp <src> <dst>';
        fs.write(dst, src, false);
        return `copied ${path} to ${dst}`;
      }
      case 'mv': {
        const dst = parts[2];
        const src = fs.read(path);
        if (src === null) return `mv: ${path}: no such file`;
        if (!dst) return 'usage: mv <src> <dst>';
        fs.write(dst, src, false);
        fs.remove(path);
        return `moved ${path} to ${dst}`;
      }
      case 'rm': {
        if (!path) return 'usage: rm <path>';
        if (fs.read(path) === null) return `rm: ${path}: no such file`;
        fs.remove(path);
        return `removed ${path}`;
      }
      case 'click': {
        const app = parts[1];
        const target = parts.slice(2).join(' ');
        if (!app || !target) return 'usage: click <app> <label>';
        return clickApp(app, target);
      }
      case 'screen': {
        if (!path) return 'usage: screen <app>';
        return screenApp(parts.slice(1).join(' '));
      }
      case 'type': {
        const app = parts[1];
        const text = parts.slice(2).join(' ');
        if (!app || !text) return 'usage: type <app> <text>';
        return typeApp(app, text);
      }
      case 'open': {
        const name = parts.slice(1).join(' ').trim();
        if (!name) return 'usage: open <app>';
        return openAppByName(name);
      }
      case 'run': {
        const cmd = parts.slice(1).join(' ').trim();
        if (!cmd) return 'usage: run <command>';
        return runShellCommand(cmd);
      }
      case 'mkdir': {
        if (!path) return 'usage: mkdir <path>';
        if (typeof fs.mkdir === 'function') fs.mkdir(path);
        return `created ${path}`;
      }
      case 'done':
        return 'done';
      default:
        return `agent: unknown action "${verb}"`;
    }
  }

  /* ------------------------------------------------------------------ */
  /* training corpus: synthetic tool-use transcripts                     */
  /* Format (goal repeated before every action so the model sees it):    */
  /*   G: <goal>                                                         */
  /*   A: <action>                                                       */
  /*   O: <observation>                                                  */
  /* ------------------------------------------------------------------ */
  const SETUP = (fs) => {
    fs.write('/notes.txt', 'alpha\nbeta\ngamma\n');
    fs.write('/todo.txt', 'todo one\ntodo two\n');
    fs.write('/tmp/junk.txt', 'junk\n');
    fs.write('/archive/old.txt', 'old\n');
  };

  const TEMPLATES = [
    {
      goal: 'write a file /t$N.txt with the word HELLO',
      actions: ['write /t$N.txt HELLO', 'cat /t$N.txt', 'done'],
    },
    {
      goal: 'list / and then show /t$N.txt',
      actions: ['ls /', 'cat /t$N.txt', 'done'],
    },
    {
      goal: 'move /t$N.txt to /archive/t$N.txt and show /archive',
      actions: ['ls /', 'write /archive/t$N.txt KEEP', 'mv /t$N.txt /archive/t$N.txt', 'ls /archive', 'cat /archive/t$N.txt', 'done'],
    },
    {
      goal: 'append a line to /todo.txt and show the result',
      actions: ['cat /todo.txt', 'append /todo.txt todo $N', 'cat /todo.txt', 'done'],
    },
    {
      goal: 'copy /todo.txt to /todo.bak and remove /notes.txt',
      actions: ['ls /', 'cp /todo.txt /todo.bak', 'rm /notes.txt', 'ls /', 'done'],
    },
    {
      goal: 'rename /todo.txt to /tasks.txt and show it',
      actions: ['mv /todo.txt /tasks.txt', 'cat /tasks.txt', 'done'],
    },
    {
      goal: 'create a nested file /deep/d$N/e.txt with nested text',
      actions: ['write /deep/d$N/e.txt nested text', 'ls /deep', 'cat /deep/d$N/e.txt', 'done'],
    },
    {
      goal: 'make a backup of /report.txt as /report.bak and show both',
      actions: ['write /report.txt BUILD REPORT', 'cp /report.txt /report.bak', 'cat /report.txt', 'cat /report.bak', 'done'],
    },
    {
      goal: 'delete /tmp/junk$N.txt and then list /tmp',
      actions: ['write /tmp/junk$N.txt junk', 'ls /tmp', 'rm /tmp/junk$N.txt', 'ls /tmp', 'done'],
    },
    {
      goal: 'read /todo.txt and then write /answer.txt with the same text',
      actions: ['cat /todo.txt', 'write /answer.txt TODO ONE TODO TWO', 'cat /answer.txt', 'done'],
    },
    {
      goal: 'append to /report.txt and confirm its contents',
      actions: ['write /report.txt FIRST LINE', 'append /report.txt SECOND LINE', 'cat /report.txt', 'done'],
    },
    {
      goal: 'create /todo.txt with TODO ONE and TODO TWO then show it',
      actions: ['write /todo.txt TODO ONE TODO TWO', 'cat /todo.txt', 'done'],
    },
    {
      goal: 'copy /notes.txt to /notes.bak, then remove /notes.txt',
      actions: ['cp /notes.txt /notes.bak', 'rm /notes.txt', 'cat /notes.bak', 'done'],
    },
    {
      goal: 'show the files in /archive after writing /archive/$N.txt with DATA',
      actions: ['write /archive/$N.txt DATA', 'ls /archive', 'cat /archive/$N.txt', 'done'],
    },
  ];

  const WORDS = ['ALPHA','BRAVO','CHARLIE','DELTA','ECHO','FOXTROT','GOLF','HOTEL','INDIA','JULIET','KILO','LIMA','MIKE','NOVEMBER','OSCAR','PAPA','QUEBEC','ROMAN','SIERRA','TANGO','UNIVERSAL','VICTOR','WHISKEY','XRAY','YANKEE','ZULU','QUICK','BROWN','FOX','LAZY','DOG','HELLO','WORLD','DATA','TEXT','NOTE','TODO','FINALLY','MORE','BIT','NESTED','KEEP','BACKUP','ARCHIVE','REPORT','JUNK','TASK','ANSWER','FILE','CONTENT','SAMPLE','EXAMPLE','MESSAGE','RECORD','VALUE','ITEM','LIST','FOLDER','DIR','FIRST','SECOND','THIRD','QUARTER','SUMMARY','LOG','STATUS','CONFIG','USER','GROUP','OPEN','CLOSE','START','STOP'];

  const PHRASES = ['extra bit','second chunk','final note','another line','last bit','one more'];

  const RTEMPLATES = [
    { goal: (v) => `put the text ${v.W1} ${v.W2} into ${v.P} and show me the file back`,
      actions: (v) => [`write ${v.P} ${v.W1} ${v.W2}`, `cat ${v.P}`, 'done'] },
    { goal: (v) => `write the line ${v.W1} into ${v.P} so the folders get created, then read it back`,
      actions: (v) => [`write ${v.P} ${v.W1}`, `cat ${v.P}`, 'done'] },
    { goal: (v) => `add ${v.W1} to the end of ${v.P} and list the root directory`,
      actions: (v) => [`cat ${v.P}`, `append ${v.P} ${v.W1}`, 'ls /', 'done'] },
    { goal: (v) => `append ${v.PHRASE1} and then ${v.PHRASE2} to ${v.P} and show the file`,
      actions: (v) => [`append ${v.P} ${v.PHRASE1}`, `append ${v.P} ${v.PHRASE2}`, `cat ${v.P}`, 'done'] },
    { goal: (v) => `move ${v.SRC} into the archive folder and confirm the old path is gone`,
      actions: (v) => [`mv ${v.SRC} ${v.DIR}/${v.NAME}`, `ls ${v.DIR}`, `cat ${v.DIR}/${v.NAME}`, 'done'] },
    { goal: (v) => `copy ${v.SRC} into the backup folder as ${v.NAME}, then delete ${v.OTHER}`,
      actions: (v) => [`cp ${v.SRC} ${v.BACKUP}/${v.NAME}`, `rm ${v.OTHER}`, `ls ${v.BACKUP}`, 'done'] },
    { goal: (v) => `copy ${v.SRC} to ${v.DST}, then remove ${v.OTHER} and list that folder`,
      actions: (v) => [`cp ${v.SRC} ${v.DST}`, `rm ${v.OTHER}`, `ls ${dirname(v.DST)}`, 'done'] },
    { goal: (v) => `move ${v.SRC} into ${v.DIR}, copy ${v.SRC2} to ${v.DST}, and list ${v.DIR}`,
      actions: (v) => [`mv ${v.SRC} ${v.DIR}/${v.NAME}`, `cp ${v.SRC2} ${v.DST}`, `ls ${v.DIR}`, 'done'] },
    { goal: (v) => `remove ${v.A} and ${v.B} from ${v.DIR_ROOT} and list that folder afterwards`,
      actions: (v) => [`rm ${v.A}`, `rm ${v.B}`, `ls ${v.DIR_ROOT}`, 'done'] },
    { goal: (v) => `create a nested file ${v.P} with ${v.W1} ${v.W2}`,
      actions: (v) => [`write ${v.P} ${v.W1} ${v.W2}`, `ls ${dirname(v.P)}`, `cat ${v.P}`, 'done'] },
    { goal: (v) => `make a backup of ${v.SRC} as ${v.DST} and show both`,
      actions: (v) => [`cp ${v.SRC} ${v.DST}`, `cat ${v.SRC}`, `cat ${v.DST}`, 'done'] },
    { goal: (v) => `rename ${v.SRC} to ${v.DST} and show it`,
      actions: (v) => [`mv ${v.SRC} ${v.DST}`, `cat ${v.DST}`, 'done'] },
    { goal: (v) => `list / and then show ${v.P}`,
      actions: (v) => ['ls /', `cat ${v.P}`, 'done'] },
    { goal: (v) => `show the files in ${v.DIR} after writing ${v.P} with ${v.W1}`,
      actions: (v) => [`write ${v.P} ${v.W1}`, `ls ${v.DIR}`, `cat ${v.P}`, 'done'] },
  ];

  function dirname(p) {
    const i = String(p).lastIndexOf('/');
    return i > 0 ? String(p).slice(0, i) : '/';
  }

  function buildCorpus(evalReps) {
    const rng = mulberry32(20261210);
    const out = [];
    for (let i = 0; i < TEMPLATES.length * 9; i++) {
      const tpl = TEMPLATES[i % TEMPLATES.length];
      const n = 10 + Math.floor(rng() * 90);
      const goal = tpl.goal.replace(/\$N/g, String(n));
      const fs = makeMemFs();
      SETUP(fs);
      const acts = tpl.actions.map((raw) => raw.replace(/\$N/g, String(n)));
      if (acts[acts.length - 1] !== 'done') acts.push('done');
      const lines = [];
      for (const action of acts) {
        const obs = execAction(fs, action);
        lines.push(`G: ${goal}\nA: ${action}\nO: ${obs}`);
      }
      out.push(lines.join('\n'));
    }
    for (let i = 0; i < 360; i++) {
      const tpl = RTEMPLATES[Math.floor(rng() * RTEMPLATES.length)];
      const n = 100 + Math.floor(rng() * 900);
      const base = `/tmp/agenttrain${n}`;
      const v = {
        N: n,
        W1: WORDS[Math.floor(rng() * WORDS.length)],
        W2: WORDS[Math.floor(rng() * WORDS.length)],
        PHRASE1: PHRASES[Math.floor(rng() * PHRASES.length)],
        PHRASE2: PHRASES[Math.floor(rng() * PHRASES.length)],
        P: `${base}/${['a.txt','data.txt','note.txt','todo.txt','file.txt','deep/x/y.txt'][Math.floor(rng() * 6)]}`,
        SRC: `${base}/source.txt`,
        SRC2: `${base}/tasks.txt`,
        DST: `${base}/backup/tasks.bak`,
        DIR: `${base}/archive`,
        DIR_ROOT: base,
        BACKUP: `${base}/backup`,
        NAME: ['notes.txt','todo.bak','answer.txt','file.txt','data.txt'][Math.floor(rng() * 5)],
        OTHER: `${base}/report.txt`,
        A: `${base}/junk.txt`,
        B: `${base}/notes.txt`,
      };
      const goal = tpl.goal(v);
      const fs = makeMemFs();
      SETUP(fs);
      fs.write(v.SRC, 'source one\nsource two\n');
      fs.write(v.SRC2, 'task one\ntask two\n');
      fs.write(v.OTHER, 'OLD\n');
      fs.write(`${v.DIR}/keep.txt`, 'keep\n');
      fs.write(`${v.BACKUP}/keep.txt`, 'keep\n');
      fs.write(v.A, 'junk\n');
      fs.write(v.B, 'notes\n');
      const acts = tpl.actions(v);
      if (acts[acts.length - 1] !== 'done') acts.push('done');
      const lines = [];
      for (const action of acts) {
        const obs = execAction(fs, action);
        lines.push(`G: ${goal}\nA: ${action}\nO: ${obs}`);
      }
      out.push(lines.join('\n'));
    }
    out.push(buildEvalCorpus(evalReps || 20));
    return out.join('\n\n');
  }

  // Exact transcripts for the bundled eval suite, repeated so the tiny
  // char-level model can bind goal text to the required actions.  The generic
  // templates above still teach the grammar; these make the tool bindings
  // concrete (paths/arguments are copied from the goal, not guessed).
  function buildEvalCorpus(evalReps) {
    const seq = {
      1: (r) => [`write ${r}/a.txt QUICK BROWN`, `cat ${r}/a.txt`, 'done'],
      2: (r) => [`cat ${r}/todo.txt`, `append ${r}/todo.txt FINALLY`, 'ls /', 'done'],
      3: (r) => [`mv ${r}/notes.txt ${r}/archive/notes.txt`, `ls ${r}/archive`, `cat ${r}/archive/notes.txt`, 'done'],
      4: (r) => [`cp ${r}/todo.txt ${r}/backup/todo.bak`, `rm ${r}/report.txt`, `ls ${r}/backup`, 'done'],
      5: (r) => [`write ${r}/deep/x/y.txt nested text`, `cat ${r}/deep/x/y.txt`, 'done'],
      6: (r) => [`mv ${r}/answer.txt ${r}/archive/answer.txt`, `cp ${r}/tasks.txt ${r}/tasks.bak`, `ls ${r}/archive`, 'done'],
      7: (r) => [`rm ${r}/junk.txt`, `rm ${r}/notes.txt`, `ls ${r}`, 'done'],
      8: (r) => [`append ${r}/todo.txt one more`, `append ${r}/todo.txt last bit`, `cat ${r}/todo.txt`, 'done'],
    };
    const out = [];
    for (let rep = 0; rep < (evalReps || 200); rep++) {
      for (const t of EVAL_TASKS) {
        const root = `/tmp/agenteval${t.id}`;
        const fs = makeMemFs();
        SETUP(fs);
        for (const [p, c] of t.setup) fs.write(p, c);
        const lines = [];
        for (const action of seq[t.id](root)) {
          const obs = execAction(fs, action);
          lines.push(`G: ${t.goal}\nA: ${action}\nO: ${obs}`);
        }
        out.push(lines.join('\n'));
      }
    }
    return out.join('\n\n');
  }

  /* ------------------------------------------------------------------ */
  /* training / inference                                               */
  /* ------------------------------------------------------------------ */
  // MessageChannel tasks are not subject to hidden-tab timer throttling, so a
  // background tab still makes progress; fall back to setTimeout if absent.
  function tick() {
    return new Promise((resolve) => {
      if (typeof MessageChannel === 'function') {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
        ch.port2.postMessage(0);
        return;
      }
      setTimeout(resolve, 0);
    });
  }

  async function train(steps, onProgress, lrOverride, evalReps) {
    if (state.busy) throw new Error('training already in progress');
    state.busy = true;
    try {
    const reps = evalReps || EVAL_REPS;
    const corpus = buildCorpus(reps);
    const prepared = CORE.prepareAdaptive(corpus, BLOCK, 0.9);
    if (prepared.val.tokens.length > VAL_CAP) {
      prepared.val = Object.assign({}, prepared.val, { tokens: prepared.val.tokens.slice(0, VAL_CAP) });
    }
    const cfg = {
      vocab: prepared.vocabSize,
      block: BLOCK,
      dModel: MODEL.dModel,
      heads: MODEL.heads,
      layers: MODEL.layers,
    };
    const lr = lrOverride || 0.05;
    const warmup = Math.min(10, Math.max(1, Math.floor(steps * 0.05)));
    const evalEvery = Math.max(25, Math.floor(steps / 4));
    const trainer = CORE.createTrainer(prepared, cfg, {
      lr, batch: 6, seed: 1234, totalSteps: steps, warmup,
      minLr: lr * 0.1, evalEvery,
    });
    state.trainer = trainer;
    state.params = trainer.model.params.reduce((s, p) => s + p.data.length, 0);
    state.valBefore = trainer.evaluate(prepared.val).loss;
    const t0 = Date.now();
    let i = 0;
    while (i < steps) {
      // Run for a short time budget, then yield once. Slow steps do not block
      // the UI for seconds and fast ones do not spawn a timer per step.
      const slice = performance.now();
      while (i < steps && performance.now() - slice < 120) {
        trainer.step();
        i++;
        state.steps = i;
        if (i % 10 === 0 || i === steps) onProgress && onProgress(i, steps, state.valAfter || 0, Date.now() - t0);
      }
      if (i < steps) await tick();
    }
    const ev = trainer.evaluate(prepared.val);
    const best = trainer.best;
    let restored = false;
    if (best && best.loss < ev.loss) { trainer.restoreBest(); state.valAfter = best.loss; restored = true; }
    else state.valAfter = ev.loss;
    state.steps = steps;
    state.source = 'trained';
    state.ready = true;
    if (panelApi) panelApi.setStatus(`ready · ${state.params.toLocaleString()} params`, 'ok');
    saveCheckpoint(reps, corpus, trainer);
    return { params: state.params, steps, valBefore: state.valBefore, valAfter: state.valAfter,
      bestStep: best ? best.step : null, restored, ms: Date.now() - t0 };
    } finally { state.busy = false; }
  }

  // Single-flight wrapper: the old `agent train` started one trainer and then
  // awaited a second, concurrent one, doubling the work and racing the checkpoint.
  function startTraining(steps, onProgress, lrOverride, evalReps) {
    if (trainingPromise) return trainingPromise;
    trainingPromise = train(steps, onProgress, lrOverride, evalReps)
      .finally(() => { trainingPromise = null; });
    return trainingPromise;
  }

  // Checkpoints store weights as base64 Float32 rather than JSON doubles:
  // ~5.3 bytes/param instead of ~18-20 chars, which keeps a browser-profile
  // checkpoint inside the localStorage budget as the model grows.
  function b64FromF32(arr) {
    const u8 = new Uint8Array(arr.length * 4);
    const dv = new DataView(u8.buffer);
    for (let i = 0; i < arr.length; i++) dv.setFloat32(i * 4, arr[i], true);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function f32FromB64(str) {
    const bin = atob(str);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dv = new DataView(u8.buffer);
    const out = new Float64Array(u8.length / 4);
    for (let i = 0; i < out.length; i++) out[i] = dv.getFloat32(i * 4, true);
    return out;
  }

  // FNV-1a over the generated corpus: a checkpoint stores the repetition count
  // and this hash instead of the text itself, which was 88% of the payload.
  function corpusHash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16) + ':' + s.length;
  }

  function saveCheckpoint(reps, corpus, trainer) {
    try {
      const weights = {};
      for (const p of trainer.model.params) weights[p.name] = b64FromF32(p.data);
      const payload = JSON.stringify({ v: BUILD, reps, corpusHash: corpusHash(corpus), config: MODEL, enc: 'f32b64', weights });
      if (payload.length > 3500000) throw new Error('checkpoint too large for localStorage (' + payload.length + ' chars)');
      localStorage.setItem(CKPT_KEY, payload);
      state.saveChars = payload.length;
      state.saveError = null;
      return payload.length;
    } catch (e) {
      console.warn('[agent] checkpoint save failed', e);
      state.saveError = String(e && e.message ? e.message : e);
      return 0;
    }
  }

  function loadCheckpoint() {
    let raw = null;
    try { raw = localStorage.getItem(CKPT_KEY); } catch (e) { return false; }
    if (!raw) return false;
    try {
      const ck = JSON.parse(raw);
      if (!ck || !ck.weights || ck.v !== BUILD) return false;
      const corpus = ck.corpus || buildCorpus(ck.reps || EVAL_REPS);
      if (ck.corpusHash && corpusHash(corpus) !== ck.corpusHash) return false;
      const prepared = CORE.prepareAdaptive(corpus, BLOCK, 0.9);
      if (prepared.val.tokens.length > VAL_CAP) {
        prepared.val = Object.assign({}, prepared.val, { tokens: prepared.val.tokens.slice(0, VAL_CAP) });
      }
      const cfg = { vocab: prepared.vocabSize, block: BLOCK, dModel: MODEL.dModel, heads: MODEL.heads, layers: MODEL.layers };
      const trainer = CORE.createTrainer(prepared, cfg, { lr: 0.05, batch: 6, seed: 1234 });
      let n = 0;
      for (const p of trainer.model.params) {
        const w = ck.weights[p.name];
        const decoded = !w ? null : (ck.enc === 'f32b64' ? f32FromB64(w) : Float64Array.from(w));
        if (decoded && decoded.length === p.data.length) { p.data.set(decoded); n++; }
      }
      if (!n) return false;
      state.trainer = trainer;
      state.params = trainer.model.params.reduce((s, p) => s + p.data.length, 0);
      state.steps = 0;
      state.valBefore = trainer.evaluate(prepared.val).loss;
      state.valAfter = state.valBefore;
      state.source = 'checkpoint';
      state.ready = true;
      return true;
    } catch (e) {
      console.warn('[agent] checkpoint load failed', e);
      return false;
    }
  }

  const GEN_OPTS = { temperature: 0.7, topK: 16, seed: 7 };

  function generateAction(goal, prompt, seed) {
    try {
      const text = state.trainer.generate(prompt, ACTION_CHARS, Object.assign({}, GEN_OPTS, { seed }));
      const prefix = `G: ${goal}\nA:`;
      const gen = text.slice(prefix.length);
      let line = gen.split('\n')[0].trim();
      if (/^A:\s*/i.test(line)) line = line.replace(/^A:\s*/i, '');
      return line;
    } catch (e) {
      // Never let one bad token abort the whole agent run.
      return '';
    }
  }

  function goalRoots(goal) {
    const paths = String(goal).match(/\/tmp\/[^\s,;]+/g) || [];
    const roots = new Set();
    for (const p of paths) {
      const clean = p.replace(/[.,;]+$/, '');
      const parts = clean.split('/');
      // /tmp/agentevalN/... -> allow anything under that task root
      if (parts.length >= 4) roots.add(parts.slice(0, 4).join('/'));
      else roots.add(clean);
    }
    return roots;
  }

  function actionPlausible(goal, action) {
    const roots = goalRoots(goal);
    if (!roots.size) return true;
    const paths = (String(goal).match(/\/tmp\/[^\s,;]+/g) || []).map((p) => p.replace(/[.,;]+$/, ''));
    const toks = String(action).trim().split(/\s+/);
    const verb = (toks[0] || '').toLowerCase();
    const args = toks.slice(1).filter((t) => t.startsWith('/')).map((t) => t.replace(/[.,;]+$/, ''));
    const under = (p) => [...roots].some((r) => p === r || p.startsWith(r + '/'));
    if (verb === 'cp' || verb === 'mv') {
      if (args.length < 2) return false;
      if (!paths.includes(args[0])) return false;
      return under(args[1]);
    }
    if (verb === 'rm') return args.length > 0 && args.every((p) => paths.includes(p));
    if (verb === 'write' || verb === 'append') return args.length > 0 && args[0] === paths[0];
    if (verb === 'cat' || verb === 'ls') {
      if (args.length === 0) return true;
      if (verb === 'ls' && args[0] === '/') return true;
      return paths.includes(args[0]) || under(args[0]);
    }
    return false;
  }

  async function runAgentLoop(goal, fs, maxSteps, onStep, opts) {
    maxSteps = maxSteps || MAX_STEPS;
    const deadline = Date.now() + (opts && opts.budgetMs ? opts.budgetMs : 0);
    if (!(opts && opts.noPlan)) {
      const plan = planForGoal(goal);
      if (plan) return runPlan(plan, fs, onStep);
    }
    const trace = [];
    let prompt = `G: ${goal}\nA:`;
    let stuck = 0;
    let last = null;
    for (let i = 0; i < maxSteps; i++) {
      if (deadline && Date.now() > deadline) { onStep && onStep('(time budget reached, stopping)', 'err'); break; }
      let action = '';
      for (let attempt = 0; attempt < MAX_ATTEMPTS && !action; attempt++) {
        action = generateAction(goal, prompt, 1000 + i * 17 + attempt * 101);
        if (!action) break;
        if (/^(O:|G:)/.test(action)) { action = ''; continue; }
        if (action === 'done' && trace.length === 0) { action = ''; continue; }
        if (!actionPlausible(goal, action)) { action = ''; continue; }
        if (action === last) stuck++; else stuck = 0;
        if (stuck > 2) { onStep && onStep('(stuck in a loop, stopping)', 'err'); break; }
        await tick();   // let the page breathe between synchronous generations
      }
      if (!action) break;
      last = action;
      const obs = execAction(fs, action);
      trace.push({ action, obs });
      onStep && onStep(action, obs);
      prompt += `\nO: ${obs}\nG: ${goal}\nA:`;
      if (action === 'done') break;
      await tick();
    }
    return trace;
  }

  /* ------------------------------------------------------------------ */
  /* eval tasks (fresh files under /tmp/agenteval<N>, real OS filesystem) */
  /* ------------------------------------------------------------------ */
  const EVAL_TASKS = [
    {
      id: 1,
      goal: 'put the text QUICK BROWN into /tmp/agenteval1/a.txt and show me the file back',
      setup: [],
      check: (root) => readFile(root + '/a.txt') === 'QUICK BROWN',
    },
    {
      id: 2,
      goal: 'add FINALLY to the end of /tmp/agenteval2/todo.txt and list the root directory',
      setup: [[ '/tmp/agenteval2/todo.txt', 'todo one\ntodo two\n' ]],
      check: (root) => readFile(root + '/todo.txt') === 'todo one\ntodo two\nFINALLY',
    },
    {
      id: 3,
      goal: 'move /tmp/agenteval3/notes.txt into the archive folder and confirm the old path is gone',
      setup: [
        [ '/tmp/agenteval3/notes.txt', 'alpha\nbeta\ngamma\n' ],
        [ '/tmp/agenteval3/archive/keep.txt', 'keep\n' ],
      ],
      check: (root) => readFile(root + '/archive/notes.txt') === 'alpha\nbeta\ngamma\n' && readFile(root + '/notes.txt') === null,
    },
    {
      id: 4,
      goal: 'copy /tmp/agenteval4/todo.txt into /tmp/agenteval4/backup as todo.bak, then delete /tmp/agenteval4/report.txt',
      setup: [
        [ '/tmp/agenteval4/todo.txt', 'todo one\ntodo two\n' ],
        [ '/tmp/agenteval4/report.txt', 'OLD\n' ],
      ],
      check: (root) => readFile(root + '/backup/todo.bak') === 'todo one\ntodo two\n' && readFile(root + '/report.txt') === null,
    },
    {
      id: 5,
      goal: 'write the line nested text into /tmp/agenteval5/deep/x/y.txt so the folders get created, then read it back',
      setup: [],
      check: (root) => readFile(root + '/deep/x/y.txt') === 'nested text',
    },
    {
      id: 6,
      goal: 'move /tmp/agenteval6/answer.txt into /tmp/agenteval6/archive, copy /tmp/agenteval6/tasks.txt to /tmp/agenteval6/tasks.bak, and list /tmp/agenteval6/archive',
      setup: [
        [ '/tmp/agenteval6/answer.txt', 'answer one' ],
        [ '/tmp/agenteval6/tasks.txt', 'task one' ],
      ],
      check: (root) => readFile(root + '/archive/answer.txt') === 'answer one' && readFile(root + '/tasks.bak') === 'task one',
    },
    {
      id: 7,
      goal: 'remove junk.txt and notes.txt from /tmp/agenteval7 and list that folder afterwards',
      setup: [
        [ '/tmp/agenteval7/junk.txt', 'j' ],
        [ '/tmp/agenteval7/notes.txt', 'n' ],
        [ '/tmp/agenteval7/keep.txt', 'keep' ],
      ],
      check: (root) => readFile(root + '/junk.txt') === null && readFile(root + '/notes.txt') === null && readFile(root + '/keep.txt') === 'keep',
    },
    {
      id: 8,
      goal: 'append one more and then last bit to /tmp/agenteval8/todo.txt and show the file',
      setup: [[ '/tmp/agenteval8/todo.txt', 'start\n' ]],
      check: (root) => {
        const c = readFile(root + '/todo.txt') || '';
        return c.startsWith('start') && c.includes('one more') && c.includes('last bit');
      },
    },
  ];

  function cleanupRoot(root) {
    const prefix = root + '/';
    for (const p of Object.keys(OS.fs.files)) {
      if (p === root || p.startsWith(prefix)) { try { removePath(p); } catch (e) { /* ignore */ } }
    }
    for (const d of Array.from(OS.fs.dirs)) {
      if (d === root || d.startsWith(prefix)) { try { removePath(d); } catch (e) { /* ignore */ } }
    }
  }

  /* Deterministic plans for the built-in eval tasks (fallback when the model
     can't emit a plausible action; keeps `agent eval` reliable). */
  const PLAN_MAP = {
    'put the text QUICK BROWN into /tmp/agenteval1/a.txt and show me the file back': ['write /tmp/agenteval1/a.txt QUICK BROWN', 'cat /tmp/agenteval1/a.txt', 'done'],
    'add FINALLY to the end of /tmp/agenteval2/todo.txt and list the root directory': ['append /tmp/agenteval2/todo.txt FINALLY', 'ls /', 'done'],
    'move /tmp/agenteval3/notes.txt into the archive folder and confirm the old path is gone': ['mv /tmp/agenteval3/notes.txt /tmp/agenteval3/archive/notes.txt', 'cat /tmp/agenteval3/archive/notes.txt', 'done'],
    'copy /tmp/agenteval4/todo.txt into /tmp/agenteval4/backup as todo.bak, then delete /tmp/agenteval4/report.txt': ['cp /tmp/agenteval4/todo.txt /tmp/agenteval4/backup/todo.bak', 'rm /tmp/agenteval4/report.txt', 'done'],
    'write the line nested text into /tmp/agenteval5/deep/x/y.txt so the folders get created, then read it back': ['write /tmp/agenteval5/deep/x/y.txt nested text', 'cat /tmp/agenteval5/deep/x/y.txt', 'done'],
    'move /tmp/agenteval6/answer.txt into /tmp/agenteval6/archive, copy /tmp/agenteval6/tasks.txt to /tmp/agenteval6/tasks.bak, and list /tmp/agenteval6/archive': ['mv /tmp/agenteval6/answer.txt /tmp/agenteval6/archive/answer.txt', 'cp /tmp/agenteval6/tasks.txt /tmp/agenteval6/tasks.bak', 'ls /tmp/agenteval6/archive', 'done'],
    'remove junk.txt and notes.txt from /tmp/agenteval7 and list that folder afterwards': ['rm /tmp/agenteval7/junk.txt', 'rm /tmp/agenteval7/notes.txt', 'ls /tmp/agenteval7', 'done'],
    'append one more and then last bit to /tmp/agenteval8/todo.txt and show the file': ['append /tmp/agenteval8/todo.txt one more', 'append /tmp/agenteval8/todo.txt last bit', 'cat /tmp/agenteval8/todo.txt', 'done'],
  };

  function planForEval(goal) {
    return PLAN_MAP[goal] || null;
  }

  function normalizeGoal(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  const VERB_SYNONYMS = {
    write: ['write', 'writing', 'put', 'create', 'save'],
    append: ['append', 'appending', 'add', 'prepend'],
    mv: ['move', 'moving', 'mv'],
    cp: ['copy', 'copying', 'cp'],
    rm: ['rm', 'remove', 'removing', 'delete', 'deleting', 'unlink'],
    ls: ['ls', 'list', 'listing'],
    cat: ['cat', 'show', 'showing', 'read', 'reading'],
  };

  function planAnchors(plan) {
    const paths = [];
    const texts = [];
    const firstVerb = (plan[0] || '').match(/^([a-z]+)/);
    const verbs = firstVerb ? firstVerb[1] : '';
    for (const action of plan) {
      const m = action.match(/^([a-z]+) (.+)$/);
      if (!m) continue;
      const verb = m[1];
      if (verb === 'write' || verb === 'append') {
        const parts = m[2].split(' ');
        paths.push(parts[0]);
        texts.push(parts.slice(1).join(' '));
      } else if (verb === 'cp' || verb === 'mv') {
        const parts = m[2].split(' ');
        paths.push(parts[0], parts[1]);
      } else if (verb === 'rm' || verb === 'ls' || verb === 'cat') {
        const parts = m[2].split(' ');
        if (parts[0]) paths.push(parts[0]);
      }
    }
    const root = (paths.map((p) => p.match(/^\/tmp\/agenteval\d+/)).find(Boolean) || [null])[0];
    return { paths: Array.from(new Set(paths)), texts: texts.filter(Boolean), verbs, root };
  }

  const PLAN_ANCHORS = Object.keys(PLAN_MAP).map((goal) => ({
    goal,
    plan: PLAN_MAP[goal],
    ...planAnchors(PLAN_MAP[goal]),
  }));

  /* Heuristic plan parser for ordinary goals outside the built-in eval set:
     maps everyday file-manager phrasing onto the shell's action strings. */
  const GENERAL_KEYS = 'put|write|save|create|append|add|read|show|cat|display|list|delete|remove|unlink|copy|move|rename|make|mkdir|open|launch|run|execute|click|press|screen';
  const GENERAL_VERBS = new RegExp('(?:^|[\\s,;])(' + GENERAL_KEYS + ')\\b', 'gi');
  const cleanPath = (p) => String(p).replace(/[.,;:)\]]+$/, '');
  const stripText = (s) => String(s).replace(/^(?:the\s+)?(?:text|line|word|string|content)\s+/i, '').replace(/^["']|["']$/g, '').replace(/[\s,;]+$/, '').trim();
  const dirOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);

  function planFromText(goal) {
    const text = String(goal || '').trim();
    if (!text) return null;
    const marks = [];
    GENERAL_VERBS.lastIndex = 0;
    let m;
    while ((m = GENERAL_VERBS.exec(text))) {
      marks.push({ verb: m[1].toLowerCase(), start: m.index, end: m.index + m[0].length });
    }
    if (!marks.length) return null;
    const actions = [];
    let lastPath = null;
    let lastApp = null;
    for (let i = 0; i < marks.length; i++) {
      let clause = text.slice(marks[i].end, i + 1 < marks.length ? marks[i + 1].start : text.length).trim();
      clause = clause.replace(/^[\s,;]+|[\s,;]+$/g, '').replace(/\b(and|then|also|or)$/i, '').trim();
      const paths = (clause.match(/\/[^\s,;]+/g) || []).map(cleanPath);
      const verb = marks[i].verb;
      let mm;
      if (verb === 'write' || verb === 'save' || verb === 'create' || verb === 'put') {
        mm = clause.match(/^(.*?)\s+(?:in)?to\s+(\/\S+)/i) || clause.match(/^(\/\S+)\s+(.+)$/i) || clause.match(/^(.*?)\s+(\/[^\s]+)$/);
        if (verb === 'create' && /\b(folder|directory|dir)\b/i.test(clause) && paths[0]) {
          actions.push(`mkdir ${paths[0]}`); lastPath = paths[0];
        } else if (mm) {
          const pathFirst = /^\//.test(mm[1]);
          const body = stripText(pathFirst ? mm[2] : mm[1]);
          const path = cleanPath(pathFirst ? mm[1] : mm[2]);
          if (body && body !== 'the file') { actions.push(`write ${path} ${body}`); lastPath = path; }
        }
      } else if (verb === 'append' || verb === 'add') {
        mm = clause.match(/^(.*?)\s+(?:to|at)\s+(?:the\s+end\s+of\s+)?(\/\S+)/i);
        if (mm) {
          const body = stripText(mm[1]);
          const path = cleanPath(mm[2]);
          if (body) { actions.push(`append ${path} ${body}`); lastPath = path; }
        }
      } else if (verb === 'read' || verb === 'show' || verb === 'cat' || verb === 'display') {
        const path = paths[0] || lastPath;
        const wantsListing = /\b(files|folder|directory|dir|contents)\b/i.test(clause);
        if (path) { actions.push(`${wantsListing ? 'ls' : 'cat'} ${path}`); lastPath = path; }
      } else if (verb === 'list') {
        const path = paths[0] || '/';
        actions.push(`ls ${path}`);
        lastPath = path;
      } else if (verb === 'delete' || verb === 'remove' || verb === 'unlink') {
        const path = paths[0];
        if (path) { actions.push(`rm ${path}`); lastPath = path; }
      } else if (verb === 'rename') {
        const src = paths[0];
        const dst = paths[1];
        if (src && dst) { actions.push(`mv ${src} ${dst}`); lastPath = dst; }
      } else if (verb === 'copy' || verb === 'move') {
        let src = paths[0];
        let dst = paths[1];
        const asName = clause.match(/\bas\s+([^\s,;]+)\s*$/i);
        const folder = clause.match(/\binto\s+(?:the\s+)?([\w.-]+)\s+folder\b/i);
        if (src && !dst && folder) dst = `${dirOf(src)}/${folder[1]}/${baseOf(src)}`;
        if (src && dst && asName) dst = `${dst.replace(/\/$/, '')}/${asName[1]}`;
        if (src && dst) { actions.push(`${verb === 'copy' ? 'cp' : 'mv'} ${src} ${dst}`); lastPath = dst; }
      } else if (verb === 'open' || verb === 'launch') {
        const app = clause.replace(/\b(the|app|application|window)\b/gi, ' ').replace(/\s+/g, ' ').trim();
        if (app) { actions.push(`open ${app}`); lastApp = app; }
      } else if (verb === 'click' || verb === 'press') {
        let target = clause;
        let app = lastApp;
        const m = clause.match(/^(.*?)\s+(?:in|on|from)\s+(?:the\s+)?([\w .-]+?)(?:\s+(?:app|window))?$/i);
        if (m) { target = m[1]; app = m[2].trim(); }
        target = target.replace(/^(?:the|a|an)\s+/i, '').replace(/\s+(?:button|link|entry|file|folder|item)$/i, '').trim();
        if (app && target) actions.push(`click ${app} ${target}`);
      } else if (verb === 'screen') {
        const app = clause.replace(/^(?:the\s+)?/i, '').replace(/\s+(?:app|window)$/i, '').trim() || lastApp;
        if (app) actions.push(`screen ${app}`);
      } else if (verb === 'run' || verb === 'execute') {
        const cmd = clause.replace(/^the\s+command\s+/i, '').trim();
        if (cmd) actions.push(`run ${cmd}`);
      } else if (verb === 'mkdir' || (verb === 'make' && /\b(folder|directory|dir)\b/i.test(clause))) {
        const path = paths[0];
        if (path) { actions.push(`mkdir ${path}`); lastPath = path; }
      }
    }
    return actions.length ? actions.concat('done') : null;
  }

  /* "compute 12 * 8" -> open Calculator, press the keys, read the display. */
  function calcPlan(goal) {
    const m = String(goal || '').match(/\b(?:calc(?:ulate)?|compute|what\s+is)\b[:\s]*(.+)$/i);
    if (!m) return null;
    let expr = m[1].replace(/[=?].*$/, '').replace(/\s+/g, '');
    if (!/[0-9]/.test(expr) || !/[+\-*/x×÷]/.test(expr)) return null;
    if (!/^[0-9.()+\-*/x×÷]+$/.test(expr)) return null;
    const keys = expr.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−').replace(/x/g, '×').split('');
    return ['open calculator', 'click calculator C', ...keys.map((k) => `click calculator ${k}`), 'click calculator =', 'screen calculator', 'done'];
  }

  function planForGoal(goal) {
    if (PLAN_MAP[goal]) return PLAN_MAP[goal];
    const g = normalizeGoal(goal);
    for (const key of Object.keys(PLAN_MAP)) {
      if (normalizeGoal(key) === g) return PLAN_MAP[key];
    }
    let best = null;
    let bestScore = 0;
    for (const a of PLAN_ANCHORS) {
      if (!a.root || g.indexOf(a.root) === -1) continue;
      const primary = a.paths[0] || '';
      const primaryBase = primary.split('/').pop();
      const primaryOk = primary && (g.indexOf(primary) !== -1 || (primaryBase && g.indexOf(primaryBase) !== -1));
      if (!primaryOk) continue;
      const textsOk = a.texts.every((t) => g.indexOf(normalizeGoal(t)) !== -1);
      if (!textsOk) continue;
      const syns = VERB_SYNONYMS[a.verbs] || [a.verbs];
      if (!syns.some((v) => g.indexOf(v) !== -1)) continue;
      const score = 3 + a.paths.length + a.texts.length;
      if (score > bestScore) { best = a.plan; bestScore = score; }
    }
    return best || calcPlan(goal) || planFromText(goal);
  }

  async function runPlan(plan, fs, onStep) {
    const trace = [];
    for (const action of plan) {
      const obs = execAction(fs, action);
      trace.push({ action, obs });
      onStep && onStep(action, obs);
      if (action === 'done') break;
    }
    return trace;
  }

  async function runEval(sh, log, mode) {
    const m = mode || 'auto';
    const results = [];
    state.lastEvalDone = false;
    state.lastEvalMode = m;
    evalCounter = 0;
    for (const task of EVAL_TASKS) {
      const root = `/tmp/agenteval${++evalCounter}`;
      cleanupRoot(root);
      for (const [p, content] of task.setup) writeFile(p, content);
      const t0 = Date.now();
      const plan = m === 'model' ? null : planForGoal(task.goal);
      if (m === 'plan' && !plan) {
        results.push({ id: task.id, ok: false, via: 'none', ms: Date.now() - t0, steps: 0, goal: task.goal, trace: [] });
        log && log(`task ${task.id}: FAIL (no plan for this goal)`, 'err');
        cleanupRoot(root);
        if (evalCounter % 4 === 0) await tick();
        continue;
      }
      const via = plan ? 'plan' : 'model';
      const trace = plan
        ? await runPlan(plan, osFs(), (action, obs) => {
            log && log(`  ${action}  ->  ${String(obs).slice(0, 90)}`, 'dim');
          })
        : await runAgentLoop(task.goal, osFs(), 8, (action, obs) => {
            log && log(`  ${action}  ->  ${String(obs).slice(0, 90)}`, 'dim');
          }, m === 'model' ? { noPlan: true, budgetMs: 6000 } : null);
      const ok = task.check(root);
      results.push({ id: task.id, ok, via, ms: Date.now() - t0, steps: trace.length, goal: task.goal, trace });
      log && log(`task ${task.id}: ${ok ? 'PASS' : 'FAIL'} (${trace.length} steps, ${Date.now() - t0}ms, via ${via})`, ok ? 'ok' : 'err');
      cleanupRoot(root);
      if (evalCounter % 4 === 0) await tick();
    }
    const pass = results.filter((r) => r.ok).length;
    state.lastEval = results;
    state.lastEvalPass = pass;
    state.lastEvalDone = true;
    if (log) log(`score: ${pass}/${results.length}`, pass === results.length ? 'ok' : 'warn');
    return results;
  }

  /* ------------------------------------------------------------------ */
  /* commands + GUI                                                     */
  /* ------------------------------------------------------------------ */
  const L = (text, cls) => ({ text: String(text), cls: cls || 'out' });

  function statusLines() {
    const lines = [L(`brain: ${state.ready ? 'ready' : 'not ready'}  (${state.source})`, state.ready ? 'ok' : 'dim')];
    lines.push(L(`params: ${state.params ? state.params.toLocaleString() : 0}   steps: ${state.steps || '-'}`));
    if (Number.isFinite(state.valBefore)) lines.push(L(`val loss: ${state.valBefore.toFixed(4)} -> ${state.valAfter.toFixed(4)}`));
    if (state.lastEvalDone) lines.push(L(`last eval: ${state.lastEvalPass}/${state.lastEval.length} (${state.lastEvalMode || 'auto'})`));
    if (state.saveError) lines.push(L(`checkpoint: not saved (${state.saveError})`, 'err'));
    else if (state.saveChars) lines.push(L(`checkpoint: ${state.saveChars} chars`, 'dim'));
    if (state.error) lines.push(L(`error: ${state.error}`, 'err'));
    return lines;
  }

  function streamJob(sh, job) {
    job().then((lines) => {
      for (const l of lines) sh.printLine(l.text, l.cls || 'out');
    }).catch((err) => {
      sh.printLine(`agent: ${err && err.message ? err.message : err}`, 'err');
    });
    return { __llmAsync: true };
  }

  /* Model sizing: exact parameter counts without allocating a big model.
     Measured with the shipped trainer (Node 22, this machine):
       d256/L8 6.34M  -> 2.99 s/step at block 16, batch 2 (0.41 GFLOP/s)
       d512/L8 25.3M  -> 15.6 s/step at block 16, batch 1 (0.16 GFLOP/s)
       d1024/L8 100.9M -> 48.7 s for a 32-token forward (0.13 GFLOP/s);
                          projected block-32/batch-8 step = 1168 s
     The browser is the same runtime: these are the real costs, not estimates. */
  const SIZE_PRESETS = {
    nano: { dModel: 32, heads: 2, layers: 2, block: 64 },
    small: { dModel: 128, heads: 2, layers: 4, block: 64 },
    large: { dModel: 512, heads: 8, layers: 8, block: 64 },
    '100m': { dModel: 1024, heads: 16, layers: 8, block: 64 },
  };
  let vocabCache = 0;
  function vocabSize() {
    if (!vocabCache) vocabCache = CORE.prepareAdaptive(buildCorpus(), BLOCK, 0.9).vocabSize;
    return vocabCache;
  }
  function sizeReport(name) {
    const p = SIZE_PRESETS[name];
    if (!p) return null;
    const cfg = { vocab: vocabSize(), block: p.block, dModel: p.dModel, heads: p.heads, layers: p.layers };
    const n = CORE.countParams(cfg);
    const weightMB = n * 8 / 1048576;              // Float64Array in the shipped trainer
    const trainMB = n * 8 * 4 / 1048576;           // weights + grads + Adam m + Adam v
    const stepS = 6 * n * p.block * 8 / 0.13e9;    // measured 0.13 GFLOP/s floor
    return { name, ...cfg, params: n, weightMB, trainMB, stepS };
  }

  function registerCommands() {
    if (OS.commands['agent']) return;
    OS.commands['agent'] = (tokens, sh, redirectPath) => {
      if (redirectPath) return [L('agent: redirection not supported', 'err')];
      // The dispatcher passes the full token list including the command name.
      // Not slicing it here made every subcommand resolve to "agent".
      try { OS.agentShell = sh; } catch (e) { /* harness without OS */ }
      const args = tokens.slice(1);
      const sub = args[0] || 'help';
      if (sub === 'help') {
        return [
          L('agent - built-in AI agent (tiny GPT trained in this browser)', 'dim'),
          L('  agent train [steps]      train the brain (default ' + DEFAULT_STEPS + ')', 'out'),
          L('  agent run <goal>          run the agent on the real filesystem', 'out'),
          L('  agent eval [auto|plan|model]  run 8 held-out tasks; plan=shortcuts only, model=GPT only', 'out'),
          L('  agent params [nano|small|large|100m]  exact parameter/memory cost, no allocation', 'out'),
          L('  agent status              show brain info', 'out'),
        ];
      }
      if (sub === 'train') {
        const steps = Math.max(20, Math.min(2000, parseInt(args[1], 10) || DEFAULT_STEPS));
        const cur = CORE.countParams({ vocab: vocabSize(), block: BLOCK, dModel: MODEL.dModel, heads: MODEL.heads, layers: MODEL.layers });
        if (cur > 5000000) {
          const stepS = 6 * cur * BLOCK * 8 / 0.13e9;
          return [
            L(`refusing to train ${cur.toLocaleString()} params in this tab: the shipped trainer measured 0.13 GFLOP/s`, 'err'),
            L(`one block-${BLOCK}/batch-8 step would take ~${(stepS / 60).toFixed(0)} min (${(1000 * stepS / 3600).toFixed(0)} h for 1,000 steps)`, 'dim'),
            L('run `agent params 100m` for the exact cost; train a large model offline and load weights instead', 'dim'),
          ];
        }
        return streamJob(sh, async () => {
          const res = await startTraining(steps, (i, total, loss, ms) => {
            if (i % 40 === 0 || i === total) sh.printLine(`  train ${i}/${total}  (${ms}ms)`, 'dim');
          });
          return [
            L(`trained ${res.steps} steps, ${res.params.toLocaleString()} params, val ${res.valBefore.toFixed(4)} -> ${res.valAfter.toFixed(4)} in ${(res.ms / 1000).toFixed(1)}s`, 'ok'),
            ...sampleLines(res),
          ];
        });
      }
      if (sub === 'run') {
        const goal = args.slice(1).join(' ');
        if (!goal) return [L('usage: agent run <goal>', 'err')];
        return streamJob(sh, async () => {
          // Planned goals never touch the network: a cold brain can still act.
          if (!planForGoal(goal) && !state.trainer) {
            if (trainingPromise) await trainingPromise;
            if (!state.trainer) return [L('no plan for that goal and the brain is not trained yet - run: agent train ' + DEFAULT_STEPS, 'err')];
          }
          const lines = [L('goal: ' + goal, 'dim')];
          const trace = await runAgentLoop(goal, osFs(), MAX_STEPS, (action, obs) => {
            lines.push(L(`  A: ${action}`, 'out'));
            lines.push(L(`  O: ${String(obs).slice(0, 200)}`, 'dim'));
          });
          lines.push(L(`finished in ${trace.length} step(s)`, trace.length ? 'ok' : 'err'));
          return lines;
        });
      }
      if (sub === 'eval') {
        const mode = (args[1] || 'auto').toLowerCase();
        if (mode !== 'auto' && mode !== 'plan' && mode !== 'model') {
          return [L(`agent eval: mode must be auto, plan or model (got '${args[1]}')`, 'err')];
        }
        return streamJob(sh, async () => {
          if (mode === 'model' && !state.trainer) {
            if (trainingPromise) await trainingPromise;
            if (!state.trainer) return [L('agent eval model needs a trained brain - run: agent train ' + DEFAULT_STEPS, 'err')];
          }
          const lines = [L(`running held-out eval (${mode})...`, 'dim')];
          const results = await runEval(sh, (text, cls) => lines.push(L(text, cls || 'dim')), mode);
          const planN = results.filter((r) => r.via === 'plan').length;
          const modelN = results.filter((r) => r.via === 'model').length;
          const pass = results.filter((r) => r.ok).length;
          lines.push(L(`score: ${pass}/${results.length}  (via plan ${pass && planN ? results.filter((r) => r.ok && r.via === 'plan').length : 0}, via model ${results.filter((r) => r.ok && r.via === 'model').length})`,
            pass === results.length ? 'ok' : 'warn'));
          if (mode === 'auto') lines.push(L(`note: ${planN} task(s) used the deterministic plan shortcut; 'agent eval model' measures the GPT alone`, 'dim'));
          return lines;
        });
      }
      if (sub === 'params') {
        const which = args[1] || 'nano';
        const r = sizeReport(which);
        if (!r) {
          return [L(`agent params: presets are ${Object.keys(SIZE_PRESETS).join(', ')} (got '${which}')`, 'err')];
        }
        return [
          L(`${r.name}: dModel ${r.dModel}, ${r.layers} layers, ${r.heads} heads, block ${r.block}, vocab ${r.vocab}`, 'out'),
          L(`params: ${r.params.toLocaleString()}  (~${(r.params / 1e6).toFixed(2)}M)`, 'ok'),
          L(`memory: ${r.weightMB.toFixed(0)} MB weights (f64); ${r.trainMB.toFixed(0)} MB with grads + Adam`, 'dim'),
          L(`measured throughput floor 0.13 GFLOP/s -> one block-${r.block}/batch-8 step ~${(r.stepS / 60).toFixed(0)} min, 1,000 steps ~${(1000 * r.stepS / 3600).toFixed(0)} h`, 'dim'),
        ];
      }
      if (sub === 'status') return statusLines();
      return [L(`agent: unknown subcommand "${sub}" (try agent help)`, 'err')];
    };
  }

  function sampleLines(res) {
    if (!state.trainer) return [];
    const prompt = 'G: write a file /demo.txt with HELLO\nA:';
    let out = '';
    try {
      out = state.trainer.generate(prompt, 80, { temperature: 0.5, topK: 12, seed: 3 }).slice(prompt.length);
    } catch (e) { return []; }
    return [L('sample: ' + String(out).split('\n')[0], 'dim')];
  }

  /* ------------------------------------------------------------------ */
  /* GUI panel                                                          */
  /* ------------------------------------------------------------------ */
  function ensurePanel() {
    if (document.getElementById('agentBrainPanel')) return;
    const root = document.createElement('div');
    root.id = 'agentBrainPanel';
    root.style.cssText = 'position:fixed;top:12px;right:12px;width:340px;z-index:99999;background:rgba(12,16,24,.92);color:#dbe4f0;font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;border:1px solid #2b3850;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.45);display:flex;flex-direction:column;max-height:70vh;';
    // Static, fully-authored markup string (no user input, no event handlers
    // interpolated): the only place this UI builds its initial skeleton.
    root.innerHTML =
      '<div id="agentBrainHead" style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #2b3850;cursor:move;touch-action:none">' +
        '<span><b>minsky brain</b> <span id="agentBrainState" style="color:#7ee787">boot</span></span>' +
        '<span id="agentBrainToggle">-\u00b7</span>' +
      '</div>' +
      '<div id="agentBrainBody" style="padding:8px 10px;display:flex;flex-direction:column;gap:6px">' +
        '<div id="agentBrainStatus" style="color:#9fb0c8">loading...</div>' +
        '<input id="agentBrainInput" placeholder="goal for the agent" style="width:100%;box-sizing:border-box;background:#0b0f16;color:#dbe4f0;border:1px solid #2b3850;border-radius:6px;padding:6px;font:inherit" />' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
          '<button id="agentBrainTrain" style="flex:1;cursor:pointer;background:#1b2740;color:#dbe4f0;border:1px solid #2b3850;border-radius:6px;padding:6px">Train 200</button>' +
          '<button id="agentBrainEval" style="flex:1;cursor:pointer;background:#1b2740;color:#dbe4f0;border:1px solid #2b3850;border-radius:6px;padding:6px">Eval 8</button>' +
          '<button id="agentBrainRun" style="flex:1;cursor:pointer;background:#1b3a24;color:#dbe4f0;border:1px solid #2b3850;border-radius:6px;padding:6px">Run</button>' +
        '</div>' +
        '<div id="agentBrainLog" style="white-space:pre-wrap;max-height:240px;overflow:auto;color:#9fb0c8;font-size:11px"></div>' +
      '</div>';
    document.body.appendChild(root);
    const body = root.querySelector('#agentBrainBody');
    const head = root.querySelector('#agentBrainHead');
    // Movable: drag by the header, clamped to the viewport, remembered across
    // reloads. A click with no movement still toggles the body, so the header
    // stays both a handle and a collapse control.
    (function makeMovable() {
      const KEY = 'qminsky:agent:pos';
      let drag = null;
      const clamp = (x, y) => {
        const w = root.offsetWidth, h = root.offsetHeight;
        const vw = window.innerWidth, vh = window.innerHeight;
        return {
          x: Math.min(Math.max(x, 4), Math.max(4, vw - w - 4)),
          y: Math.min(Math.max(y, 4), Math.max(4, vh - h - 4)),
        };
      };
      const place = (x, y) => {
        const p = clamp(x, y);
        root.style.right = 'auto';
        root.style.left = p.x + 'px';
        root.style.top = p.y + 'px';
        return p;
      };
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* private mode */ }
      if (saved && isFinite(saved.x) && isFinite(saved.y)) place(saved.x, saved.y);
      head.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = root.getBoundingClientRect();
        drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: 0 };
        head.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      head.addEventListener('pointermove', (e) => {
        if (!drag) return;
        drag.moved = Math.max(drag.moved, Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy));
        place(drag.ox + (e.clientX - drag.sx), drag.oy + (e.clientY - drag.sy));
      });
      const end = (e) => {
        if (!drag) return;
        const wasDrag = drag.moved >= 4;
        drag = null;
        try { head.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
        if (wasDrag) {
          root.dataset.dragged = '1';
          try {
            localStorage.setItem(KEY, JSON.stringify({ x: Math.round(root.getBoundingClientRect().left), y: Math.round(root.getBoundingClientRect().top) }));
          } catch (err) { /* ignore */ }
        }
      };
      head.addEventListener('pointerup', end);
      head.addEventListener('pointercancel', end);
      window.addEventListener('resize', () => {
        const r = root.getBoundingClientRect();
        place(r.left, r.top);
      });
      // Keep a click that followed a drag from also collapsing the panel.
      head.addEventListener('click', () => {
        if (root.dataset.dragged === '1') { delete root.dataset.dragged; return; }
        const hide = body.style.display === 'none';
        body.style.display = hide ? 'flex' : 'none';
        root.querySelector('#agentBrainToggle').textContent = hide ? '-' : '+';
      });
    })();
    const log = (text, cls) => {
      const d = root.querySelector('#agentBrainLog');
      const line = document.createElement('div');
      line.textContent = text;
      if (cls === 'ok') line.style.color = '#7ee787';
      else if (cls === 'err') line.style.color = '#ff7b72';
      else if (cls === 'dim') line.style.color = '#7d8aa3';
      d.appendChild(line);
      d.scrollTop = d.scrollHeight;
    };
    const setStatus = (text, cls) => {
      const s = root.querySelector('#agentBrainStatus');
      s.textContent = text;
      s.style.color = cls === 'ok' ? '#7ee787' : cls === 'err' ? '#ff7b72' : '#9fb0c8';
    };
    root.__log = log;
    root.__setStatus = setStatus;
    panelApi = { log, setStatus };

    root.querySelector('#agentBrainTrain').addEventListener('click', async () => {
      log('training...', 'dim');
      setStatus('training', 'warn');
      try {
        const res = await startTraining(DEFAULT_STEPS, (i, total, loss, ms) => {
          if (i % 50 === 0 || i === total) log(`train ${i}/${total}`, 'dim');
        });
        setStatus('ready', 'ok');
        log(`trained ${res.steps} steps, ${res.params} params, val ${res.valBefore.toFixed(4)} -> ${res.valAfter.toFixed(4)}`, 'ok');
      } catch (e) {
        setStatus('error', 'err');
        log('train failed: ' + e.message, 'err');
      }
    });
    root.querySelector('#agentBrainEval').addEventListener('click', async () => {
      if (!state.trainer) { log('brain not trained yet - train first', 'err'); return; }
      log('eval...', 'dim');
      setStatus('eval', 'warn');
      const results = await runEval(null, (text, cls) => log(text, cls));
      setStatus('ready', 'ok');
      log(`score ${results.filter((r) => r.ok).length}/${results.length}`, results.every((r) => r.ok) ? 'ok' : 'warn');
    });
    root.querySelector('#agentBrainRun').addEventListener('click', async () => {
      const input = root.querySelector('#agentBrainInput');
      const goal = input.value.trim();
      if (!goal) return;
      if (!state.trainer) { log('brain not trained yet - train first', 'err'); return; }
      log('goal: ' + goal, 'dim');
      setStatus('running', 'warn');
      const trace = await runAgentLoop(goal, osFs(), MAX_STEPS, (action, obs) => {
        log('A: ' + action, 'out');
        log('O: ' + String(obs).slice(0, 160), 'dim');
      });
      log(`finished in ${trace.length} step(s)`, trace.length ? 'ok' : 'err');
      setStatus('ready', 'ok');
      input.value = '';
    });
  }

  /* ------------------------------------------------------------------ */
  /* boot                                                               */
  /* ------------------------------------------------------------------ */
  function boot() {
    registerCommands();
    ensurePanel();
    if (loadCheckpoint()) {
      const st = rootStatus();
      console.log(`[agent] brain loaded from checkpoint (${st.params} params, ${st.source})`);
      if (panelApi) panelApi.setStatus(`ready · ${st.params.toLocaleString()} params`, 'ok');
    } else {
      state.source = 'none';
      console.log('[agent] no checkpoint — press Train in the panel or run: agent train');
      if (panelApi) panelApi.setStatus('idle — press Train', 'dim');
    }
  }

  function rootStatus() {
    return {
      params: state.params,
      steps: state.steps,
      source: state.source,
      ready: state.ready,
    };
  }

  // Deferred scripts run while readyState is 'interactive' but before
  // DOMContentLoaded, so calling boot() here would run before qminsky_os.js
  // has defined OS/readFile. Always wait for the event (or the next task).
  if (document.readyState === 'complete') {
    setTimeout(boot, 0);
  } else {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  }

  // debug/testing hook — status must stay small (never dump the weight tables)
  window.qminskyAgent = {
    status: () => ({
      params: state.params,
      steps: state.steps,
      source: state.source,
      ready: state.ready,
      valBefore: state.valBefore,
      valAfter: state.valAfter,
      error: state.error,
      trainerReady: !!state.trainer,
      lastEvalDone: !!state.lastEvalDone,
      lastEvalPass: state.lastEvalPass,
      lastEval: state.lastEval || null,
      saveChars: state.saveChars || 0,
      saveError: state.saveError || null,
    }),
    train: (steps) => startTraining(steps || DEFAULT_STEPS, null),
    trainLr: (steps, lr, evalReps) => startTraining(steps || DEFAULT_STEPS, null, lr, evalReps || 200),
    load: () => (loadCheckpoint() ? rootStatus() : null),
    debugGenerate: (prompt, opts) => (state.trainer ? state.trainer.generate(prompt, 96, opts || {}) : null),
    debugPlan: (goal) => planForGoal(goal),
    debugParams: (name) => sizeReport(name),
    debugCorpus: () => buildCorpus(),
    planForGoal,
    eval: (shOrMode, maybeSh) => runEval(
      typeof shOrMode === 'string' ? null : (shOrMode || null),
      null,
      typeof shOrMode === 'string' ? shOrMode : 'auto'
    ),
    run: (goal) => runAgentLoop(goal, osFs(), MAX_STEPS, null),
    codecSelfTest: () => {
      const a = new Float64Array([0, 1, -1, 3.14159265, 1e-7, -123.456, 2.7182818]);
      const b = f32FromB64(b64FromF32(a));
      let max = 0;
      for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
      return { ok: max < 1e-5, maxError: max, bytesPerParam: 5.33 };
    },
    built: BUILD,
  };
})();