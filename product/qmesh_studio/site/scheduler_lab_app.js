/* QMinSky CPU scheduler lab.
 *
 * Classic CPU scheduling: FCFS, SJF, non-preemptive priority, and
 * round-robin with a tunable quantum. The lab builds the full Gantt,
 * animates a playhead, and can compare every policy on the same workload.
 *
 * This is a teaching/simulator tool, not a claim about the OS real-time
 * scheduler; it uses the same process vocabulary (arrival, burst,
 * priority) as the rest of the desktop.
 */
(function () {
  if (window.makeSchedulerLabApp) return;

  var ALGOS = {
    fcfs: 'FCFS',
    sjf: 'SJF (non-preemptive)',
    priority: 'Priority (non-preemptive)',
    rr: 'Round Robin'
  };

  var NAMES = ['shell', 'editor', 'qkd', 'grover', 'vault', 'snapshot', 'browser', 'sync', 'index', 'build'];
  var COLORS = ['#5fd6c8', '#8a9df0', '#ffc86b', '#ff8fa3', '#9be49b', '#d39bff', '#6bb8ff', '#ffb86b', '#7fe3d0', '#e0a06b'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(n, d) {
    if (n == null || !isFinite(n)) return '—';
    return Number(n).toFixed(d == null ? 1 : d);
  }
  function pct(n, total) { return total > 0 ? (n / total) * 100 : 0; }
  function color(pid) {
    if (pid == null) return 'linear-gradient(90deg, #33414d, #40525f)';
    return COLORS[((pid % COLORS.length) + COLORS.length) % COLORS.length];
  }
  function receipt(action, meta, inputs, outputs) {
    if (!window.QMSAudit || typeof window.QMSAudit.append !== 'function') return { ok: false, error: 'audit core unavailable' };
    try { return window.QMSAudit.append(action, meta || {}, inputs || [], outputs || []); }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  }

  function makeProcesses(kind) {
    var ps;
    if (kind === 'interactive') {
      ps = [
        { pid: 1, name: 'browser', arrival: 0, burst: 7, priority: 3 },
        { pid: 2, name: 'editor', arrival: 1, burst: 4, priority: 4 },
        { pid: 3, name: 'qkd', arrival: 2, burst: 9, priority: 2 },
        { pid: 4, name: 'sync', arrival: 4, burst: 3, priority: 3 },
        { pid: 5, name: 'index', arrival: 6, burst: 5, priority: 5 }
      ];
    } else if (kind === 'batch') {
      ps = [
        { pid: 1, name: 'compile', arrival: 0, burst: 14, priority: 4 },
        { pid: 2, name: 'test', arrival: 1, burst: 8, priority: 3 },
        { pid: 3, name: 'package', arrival: 2, burst: 11, priority: 4 },
        { pid: 4, name: 'deploy', arrival: 5, burst: 6, priority: 2 },
        { pid: 5, name: 'cleanup', arrival: 9, burst: 4, priority: 5 }
      ];
    } else if (kind === 'mixed') {
      ps = [
        { pid: 1, name: 'shell', arrival: 0, burst: 5, priority: 3 },
        { pid: 2, name: 'qkd', arrival: 1, burst: 12, priority: 2 },
        { pid: 3, name: 'editor', arrival: 3, burst: 4, priority: 4 },
        { pid: 4, name: 'grover', arrival: 4, burst: 8, priority: 3 },
        { pid: 5, name: 'snapshot', arrival: 7, burst: 6, priority: 5 },
        { pid: 6, name: 'build', arrival: 10, burst: 10, priority: 2 }
      ];
    } else {
      var n = 5 + Math.floor(Math.random() * 4);
      ps = [];
      for (var i = 0; i < n; i++) {
        ps.push({
          pid: i + 1,
          name: NAMES[i % NAMES.length],
          arrival: Math.floor(Math.random() * 9),
          burst: 2 + Math.floor(Math.random() * 11),
          priority: 1 + Math.floor(Math.random() * 5)
        });
      }
      ps.sort(function (a, b) { return a.arrival - b.arrival || a.pid - b.pid; });
    }
    return ps.map(function (p, i) {
      return {
        pid: p.pid,
        name: p.name || NAMES[i % NAMES.length],
        arrival: p.arrival,
        burst: p.burst,
        priority: p.priority == null ? 3 : p.priority,
        mem: 8 + ((i * 7) % 24)
      };
    });
  }

  function buildSchedule(input, algo, quantum) {
    var rows = input.map(function (p) {
      return {
        pid: p.pid, name: p.name, arrival: p.arrival, burst: p.burst,
        priority: p.priority, mem: p.mem || 8,
        remaining: p.burst, completion: 0, response: null, first: null
      };
    });
    var gantt = [];
    var done = {};
    var time = 0;
    var lastPid = null;

    function readyLabels(exclude) {
      return rows.filter(function (p) { return !done[p.pid] && p.arrival <= time && p.pid !== exclude; })
        .map(function (p) { return 'p' + p.pid; });
    }

    if (algo === 'rr') {
      var remaining = {};
      rows.forEach(function (p) { remaining[p.pid] = p.burst; });
      var ready = [];
      var current = null;

      function addArrived() {
        rows.slice().sort(function (a, b) { return a.arrival - b.arrival || a.pid - b.pid; })
          .forEach(function (p) {
            if (!done[p.pid] && p.arrival <= time && !ready.some(function (q) { return q.pid === p.pid; }) && !(current && current.pid === p.pid)) {
              ready.push(p);
            }
          });
      }

      while (Object.keys(done).length < rows.length) {
        addArrived();
        if (!current) {
          if (!ready.length) {
            var nextArrival = Math.min.apply(null, rows.filter(function (p) { return !done[p.pid]; }).map(function (p) { return p.arrival; }));
            gantt.push({ start: time, end: nextArrival, pid: null, label: 'idle', ready: [] });
            time = nextArrival;
            addArrived();
            continue;
          }
          current = ready.shift();
          if (current.response == null) {
            current.response = time - current.arrival;
            current.first = time;
          }
          if (lastPid != null && lastPid !== current.pid) { /* counted from gantt below */ }
          lastPid = current.pid;
        }
        var exec = Math.min(quantum, remaining[current.pid]);
        var start = time;
        time += exec;
        remaining[current.pid] -= exec;
        var readyNow = ready.map(function (p) { return 'p' + p.pid; });
        if (remaining[current.pid] === 0) {
          current.completion = time;
          gantt.push({ start: start, end: time, pid: current.pid, label: 'p' + current.pid, ready: readyNow });
          done[current.pid] = true;
          current = null;
          lastPid = null;
        } else {
          ready.push(current);
          gantt.push({ start: start, end: time, pid: current.pid, label: 'p' + current.pid, ready: readyNow });
          current = null;
          lastPid = null;
        }
      }
    } else {
      while (Object.keys(done).length < rows.length) {
        var available = rows.filter(function (p) { return !done[p.pid] && p.arrival <= time; });
        if (!available.length) {
          var next = Math.min.apply(null, rows.filter(function (p) { return !done[p.pid]; }).map(function (p) { return p.arrival; }));
          gantt.push({ start: time, end: next, pid: null, label: 'idle', ready: [] });
          time = next;
          continue;
        }
        var chosen;
        if (algo === 'fcfs') {
          chosen = available.slice().sort(function (a, b) { return a.arrival - b.arrival || a.pid - b.pid; })[0];
        } else if (algo === 'sjf') {
          chosen = available.slice().sort(function (a, b) { return a.burst - b.burst || a.arrival - b.arrival || a.pid - b.pid; })[0];
        } else {
          chosen = available.slice().sort(function (a, b) { return a.priority - b.priority || a.arrival - b.arrival || a.pid - b.pid; })[0];
        }
        var start2 = time;
        time += chosen.burst;
        chosen.completion = time;
        if (chosen.response == null) {
          chosen.response = start2 - chosen.arrival;
          chosen.first = start2;
        }
        gantt.push({ start: start2, end: time, pid: chosen.pid, label: 'p' + chosen.pid, ready: readyLabels(chosen.pid) });
        done[chosen.pid] = true;
        lastPid = chosen.pid;
      }
    }

    var total = gantt.length ? gantt[gantt.length - 1].end : 0;
    var cpuBusy = gantt.filter(function (s) { return s.pid != null; }).reduce(function (a, s) { return a + (s.end - s.start); }, 0);
    var contextSwitches = 0;
    var prev = null;
    gantt.forEach(function (s) {
      if (s.pid != null && prev != null && s.pid !== prev) contextSwitches++;
      prev = s.pid;
    });

    rows.forEach(function (p) {
      p.turnaround = p.completion - p.arrival;
      p.wait = p.turnaround - p.burst;
      p.normalized = p.burst > 0 ? p.turnaround / p.burst : 0;
    });
    function avg(key) { return rows.reduce(function (a, p) { return a + p[key]; }, 0) / rows.length; }
    return {
      rows: rows,
      gantt: gantt,
      total: total,
      contextSwitches: contextSwitches,
      cpuUtil: total > 0 ? cpuBusy / total : 0,
      throughput: total > 0 ? rows.length / total : 0,
      averages: {
        wait: avg('wait'),
        turnaround: avg('turnaround'),
        response: avg('response'),
        normalized: avg('normalized')
      }
    };
  }

  function makeSchedulerLabApp(opts) {
    opts = opts || {};
    var app = {
      label: 'Scheduler Lab',
      icon: '▦',
      defaultWidth: 1180,
      defaultHeight: 840,
      baseMem: 2048,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.body = body;

        var state = {
          kind: 'mixed',
          algo: 'rr',
          quantum: 4,
          procs: makeProcesses('mixed'),
          schedule: null,
          playhead: 0,
          playing: false,
          timer: 0,
          compare: false,
          results: {}
        };
        this._timer = 0;

        body.innerHTML = '<div class="lab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">Scheduler Lab</div>' +
            '<div class="lab-sub">CPU scheduling · FCFS, SJF, priority, round-robin · Gantt, metrics, and a same-workload comparison</div></div>' +
            '<div class="lab-actions">' +
              '<label class="lab-inline">Preset <select data-act="preset">' +
                '<option value="interactive">Interactive</option>' +
                '<option value="batch">Batch</option>' +
                '<option value="mixed" selected>Mixed</option>' +
                '<option value="random">Random</option>' +
              '</select></label>' +
              '<label class="lab-inline">Policy <select data-act="algo">' +
                Object.keys(ALGOS).map(function (k) { return '<option value="' + k + '"' + (k === 'rr' ? ' selected' : '') + '>' + esc(ALGOS[k]) + '</option>'; }).join('') +
              '</select></label>' +
              '<label class="lab-inline">Quantum <input type="number" min="1" max="20" value="4" data-act="quantum" /></label>' +
              '<button class="lab-btn primary" data-act="run">Run</button>' +
              '<button class="lab-btn" data-act="step">Step</button>' +
              '<button class="lab-btn" data-act="restart">Restart</button>' +
              '<button class="lab-btn" data-act="compare">Compare</button>' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Ready. Choose a workload and policy, then run or step the schedule.</div>' +
          '<div class="lab-grid">' +
            '<div class="lab-panel" style="grid-column:1 / -1">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Gantt</div><span class="lab-pill lab-mono" data-schedule-label>—</span></div>' +
              '<div class="gantt" data-gantt></div>' +
              '<div class="gantt-axis" data-axis></div>' +
              '<div class="lab-muted" style="margin-top:7px">Bars are CPU executions; gray is idle. The playhead moves with Run/Step.</div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Processes</div><span class="lab-mono lab-dim" data-proc-count>—</span></div>' +
              '<div class="sched-table-wrap"><table class="sched-table" data-procs></table></div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Metrics</div><span class="lab-pill lab-mono" data-verdict>—</span></div>' +
              '<div class="metric-grid" data-metrics></div>' +
              '<div class="lab-bars" data-resource-bars></div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Live</div><span class="lab-mono lab-dim" data-live-state>—</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Time</dt><dd data-live-time>—</dd>' +
                '<dt>Running</dt><dd data-live-run>—</dd>' +
                '<dt>Ready queue</dt><dd data-live-ready>—</dd>' +
                '<dt>Last event</dt><dd data-live-event>—</dd>' +
              '</dl>' +
              '<div class="lab-muted" style="margin-top:7px">The ready list is the set of arrived, not-yet-selected processes at the current Gantt segment.</div>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel" data-compare-panel hidden>' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Same-workload comparison</div><span class="lab-mono lab-dim">lower is better for wait/turnaround/response</span></div>' +
            '<div class="compare-wrap"><table class="compare-table" data-compare></table></div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Event log</div><span class="lab-mono lab-dim">scheduling decisions</span></div>' +
            '<pre class="lab-log" data-log></pre>' +
          '</div>' +
        '</div>';

        var $ = function (sel) { return body.querySelector(sel); };
        var statusEl = $('[data-status]');
        var ganttEl = $('[data-gantt]');
        var axisEl = $('[data-axis]');
        var scheduleLabel = $('[data-schedule-label]');
        var procCount = $('[data-proc-count]');
        var procTable = $('[data-procs]');
        var metricsEl = $('[data-metrics]');
        var verdict = $('[data-verdict]');
        var liveState = $('[data-live-state]');
        var liveTime = $('[data-live-time]');
        var liveRun = $('[data-live-run]');
        var liveReady = $('[data-live-ready]');
        var liveEvent = $('[data-live-event]');
        var resourceBars = $('[data-resource-bars]');
        var comparePanel = $('[data-compare-panel]');
        var compareTable = $('[data-compare]');
        var logEl = $('[data-log]');
        var algoSel = $('[data-act="algo"]');
        var quantumInput = $('[data-act="quantum"]');
        var presetSel = $('[data-act="preset"]');
        var runBtn = $('[data-act="run"]');

        function setStatus(text, cls) {
          statusEl.className = 'lab-status' + (cls ? ' ' + cls : '');
          statusEl.textContent = text;
        }
        function logLine(kind, text) {
          var line = document.createElement('div');
          line.className = kind || '';
          line.textContent = text;
          logEl.appendChild(line);
          while (logEl.childNodes.length > 200) logEl.removeChild(logEl.firstChild);
        }
        function build() {
          state.procs = makeProcesses(state.kind);
          state.schedule = buildSchedule(state.procs, state.algo, Math.max(1, parseInt(state.quantum, 10) || 1));
          state.playhead = 0;
          state.results = {};
          render();
        }
        function currentSegment() {
          var gs = state.schedule.gantt;
          for (var i = 0; i < gs.length; i++) {
            if (state.playhead >= gs[i].start && state.playhead < gs[i].end) return gs[i];
          }
          return gs.length ? gs[gs.length - 1] : null;
        }
        function stateFor(p) {
          if (state.playhead < p.arrival) return 'waiting';
          if (p.completion && state.playhead >= p.completion) return 'done';
          var seg = currentSegment();
          if (seg && seg.pid === p.pid) return 'running';
          return 'ready';
        }
        function renderGantt() {
          var total = state.schedule.total || 1;
          var html = state.schedule.gantt.map(function (seg) {
            var left = pct(seg.start, total);
            var width = Math.max(0.2, pct(seg.end - seg.start, total));
            var cls = seg.pid == null ? 'gantt-seg idle' : 'gantt-seg';
            var title = seg.label + '  [' + seg.start + '→' + seg.end + ']';
            return '<div class="' + cls + '" style="left:' + left.toFixed(4) + '%;width:' + width.toFixed(4) + '%;background:' + color(seg.pid) + '" title="' + esc(title) + '">' +
              (width > 5 ? '<span class="gantt-label">' + esc(seg.label) + '</span>' : '') +
            '</div>';
          }).join('');
          var ph = Math.max(0, Math.min(1, state.playhead / total));
          html += '<div class="playhead" style="left:' + (ph * 100).toFixed(4) + '%"></div>';
          ganttEl.innerHTML = html;
          var ticks = [0, 0.25, 0.5, 0.75, 1].map(function (f) {
            var t = f * total;
            return '<span>' + fmt(t, 0) + '</span>';
          }).join('');
          axisEl.innerHTML = '<span>0</span><span>' + fmt(total * 0.25, 0) + '</span><span>' + fmt(total * 0.5, 0) + '</span><span>' + fmt(total * 0.75, 0) + '</span><span>' + fmt(total, 0) + '</span>';
          scheduleLabel.textContent = ALGOS[state.algo] + (state.algo === 'rr' ? ' · q=' + state.quantum : '') + ' · ' + state.schedule.rows.length + ' processes';
        }
        function renderProcs() {
          var rows = state.schedule.rows.slice().sort(function (a, b) { return a.pid - b.pid; });
          procCount.textContent = rows.length + ' processes';
          procTable.innerHTML = '<thead><tr><th>PID</th><th>Name</th><th>Arr</th><th>Burst</th><th>Pri</th><th>Wait</th><th>Turn</th><th>Resp</th><th>Done</th><th>State</th></tr></thead><tbody>' +
            rows.map(function (p) {
              var st = stateFor(p);
              return '<tr class="' + (st === 'running' ? 'running' : '') + '">' +
                '<td>' + p.pid + '</td><td>' + esc(p.name) + '</td><td>' + p.arrival + '</td><td>' + p.burst + '</td><td>' + p.priority + '</td>' +
                '<td>' + fmt(p.wait) + '</td><td>' + fmt(p.turnaround) + '</td><td>' + fmt(p.response) + '</td><td>' + p.completion + '</td>' +
                '<td><span class="tag ' + st + '">' + st + '</span></td></tr>';
            }).join('') + '</tbody>';
        }
        function renderMetrics() {
          var a = state.schedule.averages;
          var best = a.wait;
          metricsEl.innerHTML =
            '<div class="metric"><div class="m-label">Avg wait</div><div class="m-value">' + fmt(a.wait) + '</div></div>' +
            '<div class="metric"><div class="m-label">Avg turnaround</div><div class="m-value">' + fmt(a.turnaround) + '</div></div>' +
            '<div class="metric"><div class="m-label">Avg response</div><div class="m-value">' + fmt(a.response) + '</div></div>' +
            '<div class="metric"><div class="m-label">Throughput</div><div class="m-value">' + fmt(state.schedule.throughput, 2) + '/time</div></div>' +
            '<div class="metric"><div class="m-label">CPU util</div><div class="m-value">' + fmt(state.schedule.cpuUtil * 100, 1) + '%</div></div>' +
            '<div class="metric"><div class="m-label">Context switches</div><div class="m-value">' + state.schedule.contextSwitches + '</div></div>';
          var memMax = 128;
          var memNow = state.schedule.rows.filter(function (p) { return p.arrival <= state.playhead && (!p.completion || state.playhead < p.completion); })
            .reduce(function (a, p) { return a + (p.mem || 0); }, 0);
          var bars = [
            { label: 'CPU', value: state.schedule.cpuUtil, cls: '' },
            { label: 'Memory', value: Math.min(1, memNow / memMax), cls: memNow > 96 ? 'hot' : '' },
            { label: 'Ready queue', value: state.schedule.rows.filter(function (p) { return p.arrival <= state.playhead && (!p.completion || state.playhead < p.completion) && !(currentSegment() && currentSegment().pid === p.pid); }).length / Math.max(1, state.schedule.rows.length), cls: '' }
          ];
          resourceBars.innerHTML = bars.map(function (b) {
            return '<div class="lab-bar-row"><span>' + b.label + '</span><div class="lab-bar-track"><div class="lab-bar-fill ' + (b.cls || '') + '" style="width:' + (Math.max(0, Math.min(1, b.value)) * 100).toFixed(1) + '%"></div></div><span>' + fmt(b.value * 100, 0) + '%</span></div>';
          }).join('');
          verdict.textContent = state.playhead >= state.schedule.total ? 'complete' : 'running';
          verdict.className = 'lab-pill lab-mono ' + (state.playhead >= state.schedule.total ? 'ok' : 'warn');
        }
        function renderLive() {
          var seg = currentSegment();
          var running = seg && seg.pid != null ? 'p' + seg.pid : (seg && seg.pid == null ? 'idle' : '—');
          var ready;
          if (state.algo === 'rr' && seg) {
            ready = (seg.ready || []).join(', ') || '—';
          } else {
            ready = state.schedule.rows.filter(function (p) {
              return p.arrival <= state.playhead && (!p.completion || state.playhead < p.completion) && p.pid !== (seg ? seg.pid : null);
            }).sort(function (a, b) { return a.arrival - b.arrival || a.pid - b.pid; })
              .map(function (p) { return 'p' + p.pid; }).join(', ') || '—';
          }
          var last = state.schedule.gantt.slice().reverse().find(function (s) { return s.end <= state.playhead + 1e-9; }) || seg;
          liveState.textContent = state.playing ? 'running' : (state.playhead >= state.schedule.total ? 'complete' : 'paused');
          liveTime.textContent = fmt(state.playhead, 1) + ' / ' + fmt(state.schedule.total, 1);
          liveRun.textContent = running;
          liveReady.textContent = ready;
          liveEvent.textContent = last ? (last.label + ' [' + last.start + '→' + last.end + ']') : '—';
        }
        function render() {
          if (!state.schedule) build();
          renderGantt();
          renderProcs();
          renderMetrics();
          renderLive();
        }
        function setPlaying(on) {
          state.playing = on;
          runBtn.textContent = on ? 'Pause' : 'Run';
          if (on) {
            if (state.playhead >= state.schedule.total) state.playhead = 0;
            clearInterval(state.timer);
            state.timer = setInterval(function () {
              state.playhead += 1;
              if (state.playhead >= state.schedule.total) {
                state.playhead = state.schedule.total;
                setPlaying(false);
              }
              render();
            }, 140);
            this._timer = state.timer;
          } else {
            clearInterval(state.timer);
            state.timer = 0;
            this._timer = 0;
          }
        }
        function step() {
          if (state.playhead >= state.schedule.total) return;
          state.playhead = Math.min(state.schedule.total, state.playhead + 1);
          render();
        }
        function restart() {
          setPlaying(false);
          state.playhead = 0;
          render();
        }
        function runCompare() {
          var algorithms = [
            { key: 'fcfs', label: 'FCFS', quantum: 0 },
            { key: 'sjf', label: 'SJF', quantum: 0 },
            { key: 'priority', label: 'Priority', quantum: 0 },
            { key: 'rr', label: 'RR q=2', quantum: 2 },
            { key: 'rr', label: 'RR q=4', quantum: 4 },
            { key: 'rr', label: 'RR q=8', quantum: 8 }
          ];
          var rows = algorithms.map(function (a) {
            var s = buildSchedule(state.procs, a.key, a.quantum);
            return { label: a.label, wait: s.averages.wait, turnaround: s.averages.turnaround, response: s.averages.response, throughput: s.throughput, cpu: s.cpuUtil, ctx: s.contextSwitches };
          });
          var bestWait = Math.min.apply(null, rows.map(function (r) { return r.wait; }));
          var bestTurn = Math.min.apply(null, rows.map(function (r) { return r.turnaround; }));
          var bestResp = Math.min.apply(null, rows.map(function (r) { return r.response; }));
          compareTable.innerHTML = '<thead><tr><th>Policy</th><th>Avg wait</th><th>Avg turnaround</th><th>Avg response</th><th>Throughput</th><th>CPU</th><th>Ctx sw</th></tr></thead><tbody>' +
            rows.map(function (r) {
              var tags = [];
              if (r.wait === bestWait) tags.push('best wait');
              if (r.turnaround === bestTurn) tags.push('best turnaround');
              if (r.response === bestResp) tags.push('best response');
              return '<tr><td>' + esc(r.label) + '</td><td>' + fmt(r.wait) + '</td><td>' + fmt(r.turnaround) + '</td><td>' + fmt(r.response) + '</td><td>' + fmt(r.throughput, 2) + '</td><td>' + fmt(r.cpu * 100, 1) + '%</td><td>' + r.ctx + '</td><td><span class="tag ok">' + (tags.join(' · ') || '—') + '</span></td></tr>';
            }).join('') + '</tbody>';
          comparePanel.hidden = false;
          state.results = rows;
          logLine('ok', 'Comparison: ' + rows.map(function (r) { return r.label + ' (wait ' + fmt(r.wait) + ')'; }).join(' · '));
          var rec = receipt('scheduler.compare', { policy: state.algo, quantum: state.quantum, count: state.procs.length, results: rows }, [], [{ stream: 'scheduler.compare', sha256: 'compared' }]);
          if (rec && rec.ok) logLine('dim', 'Comparison receipt seq ' + rec.receipt.seq + ' appended.');
        }

        body.addEventListener('click', function (e) {
          var btn = e.target.closest('[data-act]');
          if (!btn) return;
          var act = btn.dataset.act;
          if (act === 'run') setPlaying(!state.playing);
          else if (act === 'step') step();
          else if (act === 'restart') restart();
          else if (act === 'compare') runCompare();
        });
        body.addEventListener('change', function (e) {
          var el = e.target;
          if (el.dataset && el.dataset.act === 'algo') {
            state.algo = el.value;
            if (state.algo !== 'rr') quantumInput.disabled = false;
            build();
            setStatus('Loaded ' + state.kind + ' workload with ' + ALGOS[state.algo] + '.', 'ok');
          } else if (el.dataset && el.dataset.act === 'quantum') {
            state.quantum = Math.max(1, parseInt(el.value, 10) || 1);
            build();
            setStatus('Round robin quantum set to ' + state.quantum + '.', 'ok');
          } else if (el.dataset && el.dataset.act === 'preset') {
            state.kind = el.value;
            build();
            setStatus('Loaded ' + state.kind + ' workload.', 'ok');
          }
        });
        body.addEventListener('input', function (e) {
          if (e.target && e.target.dataset && e.target.dataset.act === 'quantum') {
            state.quantum = Math.max(1, parseInt(e.target.value, 10) || 1);
          }
        });

        build();
        setStatus('Ready. The mixed workload has six processes; try Compare to see FCFS, SJF, priority, and RR quanta side by side.', 'ok');
        logLine('dim', 'Scheduler lab ready. Run/Step animates the Gantt; Compare rebuilds the same workload under six policies.');
      },

      destroy: function () {
        if (this._timer) clearInterval(this._timer);
        this._timer = 0;
      }
    };
    return app;
  }

  window.makeSchedulerLabApp = makeSchedulerLabApp;
})();
