/* MZI Studio — browser frontend.
 *
 * The SVL module is the compute engine.  This file only:
 *   1. instantiates the compiled wasm with the two table externs,
 *   2. calls qmesh_studio_table4 / qmesh_studio_qsim4 for each one-photon
 *      input basis,
 *   3. renders the six-MZI program, the target/table/qsim 4x4 matrices,
 *      and the selected 4x4 error heatmap.
 *
 * No numeric synthesis happens here.  The target matrices and table indices
 * come from presets.json, which generate_presets.py produced from the same
 * exact/real models used by verify.py.
 */

"use strict";

const Q = 10000;
const TABLE_SCALE = 128; // t / 128 * pi
const TABLE_PAIR = [
  [0, 1],
  [2, 3],
  [1, 2],
  [0, 1],
  [2, 3],
  [1, 2],
];

// The wasm module owns a bump/free-list allocator from address 0.  Keep the
// host input/output buffers in the last page, well above any realistic heap
// high-water mark, and recreate DataViews because the module may grow memory.
const TABLE_ADDR = 0x0f0000;
const QSIM_ADDR = 0x0f0400;

const state = {
  presets: [],
  index: 0,
  current: null,
  exports: null,
  target: null,
  table: null,
  qsim: null,
  metrics: null,
  diff: "table-target",
  selected: { r: 0, c: 0 },
};

const DIFFS = {
  "table-target": (table, qsim, target) => sub(table, target),
  "qsim-target": (table, qsim, target) => sub(qsim, target),
  "table-qsim": (table, qsim, target) => sub(table, qsim),
};

const DIFF_INFO = {
  "table-target": {
    label: "Δ table",
    hint: "table − target · includes index quantization",
  },
  "qsim-target": {
    label: "Δ qsim",
    hint: "qsim − target · index quantization only",
  },
  "table-qsim": {
    label: "Δ fixed",
    hint: "table − qsim · Q10000 fixed-point only",
  },
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function escapeHTML(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function deg(x) {
  return (x * 180) / Math.PI;
}

function rad(x) {
  return x;
}

function fmtExact(x) {
  if (!Number.isFinite(x)) return "—";
  if (x === 0) return "0";
  const a = Math.abs(x);
  if (a >= 1e-3) return x.toFixed(6);
  return x.toExponential(3);
}

function fmtMetric(x) {
  if (!Number.isFinite(x)) return "—";
  if (x === 0) return "0";
  const a = Math.abs(x);
  if (a < 1e-4) return x.toExponential(2);
  if (a < 0.01) return x.toFixed(5);
  return x.toFixed(6);
}

function fmtCell(x) {
  if (!Number.isFinite(x)) return "—";
  if (x === 0) return "0";
  const a = Math.abs(x);
  if (a >= 1e-3) return x.toFixed(3);
  if (a >= 1e-4) return x.toFixed(4);
  return x.toExponential(1);
}

function sub(a, b) {
  return a.map((row, r) => row.map((v, c) => v - b[r][c]));
}

function maxAbs(m) {
  let best = 0;
  for (const row of m) for (const v of row) best = Math.max(best, Math.abs(v));
  return best;
}

function transpose(a) {
  return [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => a[c][r]));
}

function matMul(a, b) {
  return [0, 1, 2, 3].map((r) =>
    [0, 1, 2, 3].map((c) =>
      [0, 1, 2, 3].reduce((s, k) => s + a[r][k] * b[k][c], 0)
    )
  );
}

const BLUE = [59, 130, 246];
const DARK = [11, 17, 24];
const CYAN = [34, 211, 238];

function mixStop(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const f = (t - t0) / (t1 - t0 || 1);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

function colorFor(v, max) {
  const scale = max === 0 ? 1 : max;
  const t = Math.max(-1, Math.min(1, v / scale));
  const [r, g, b] = mixStop(
    [
      [-1, BLUE],
      [0, DARK],
      [1, CYAN],
    ],
    t
  );
  return `rgb(${r}, ${g}, ${b})`;
}

function textColorFor(v, max) {
  const scale = max === 0 ? 1 : max;
  const t = Math.max(-1, Math.min(1, v / scale));
  if (t > 0.62) return "#041014";
  if (t < -0.55) return "#f4fbff";
  return "#dbe7ef";
}

/* ---------- wasm ABI ---------- */

function dv() {
  return new DataView(state.exports.memory.buffer);
}

function writeI32(addr, values) {
  const d = dv();
  d.setInt32(addr, values.length, true);
  values.forEach((v, i) => d.setInt32(addr + 4 + 4 * i, v | 0, true));
}

function readI32(addr, n) {
  const d = dv();
  const out = [];
  for (let i = 0; i < n; i++) out.push(d.getInt32(addr + 4 + 4 * i, true));
  return out;
}

function writeF32(addr, values) {
  const d = dv();
  d.setInt32(addr, values.length, true);
  values.forEach((v, i) => d.setFloat32(addr + 4 + 4 * i, v, true));
}

function readF32(addr, n) {
  const d = dv();
  const out = [];
  for (let i = 0; i < n; i++) out.push(d.getFloat32(addr + 4 + 4 * i, true));
  return out;
}

function callTable(indices) {
  const cols = [];
  for (let b = 0; b < 4; b++) {
    writeI32(TABLE_ADDR, [
      b === 0 ? Q : 0,
      b === 1 ? Q : 0,
      b === 2 ? Q : 0,
      b === 3 ? Q : 0,
    ]);
    state.exports.qmesh_studio_table4(TABLE_ADDR, ...indices);
    cols.push(readI32(TABLE_ADDR, 4).map((v) => v / Q));
  }
  return [0, 1, 2, 3].map((r) => [
    cols[0][r],
    cols[1][r],
    cols[2][r],
    cols[3][r],
  ]);
}

function callQsim(indices) {
  const cols = [];
  for (let b = 0; b < 4; b++) {
    const st = new Array(16).fill(0);
    st[1 << b] = 1.0;
    writeF32(QSIM_ADDR, st);
    state.exports.qmesh_studio_qsim4(QSIM_ADDR, ...indices);
    const amps = readF32(QSIM_ADDR, 16);
    cols.push([1, 2, 4, 8].map((idx) => amps[idx]));
  }
  return [0, 1, 2, 3].map((r) => [
    cols[0][r],
    cols[1][r],
    cols[2][r],
    cols[3][r],
  ]);
}

/* ---------- rendering ---------- */

function renderChips() {
  const chips = $("#chips");
  chips.innerHTML = "";
  state.presets.forEach((p, i) => {
    const btn = el("button", `chip ${p.family}${i === state.index ? " active" : ""}`);
    btn.type = "button";
    btn.role = "tab";
    btn.dataset.preset = p.id;
    btn.setAttribute("aria-selected", String(i === state.index));
    btn.title = p.description;
    btn.append(
      el("span", "chip-dot"),
      el("span", "", p.label),
      el("span", "chip-key", String(i + 1).padStart(2, "0"))
    );
    chips.appendChild(btn);
  });
  $("#presetCount").textContent = `${state.presets.length} presets · 0..π table`;
}

function renderDescription() {
  const p = state.current;
  $("#descFamily").textContent = p.family;
  $("#descTable").textContent = `129-point 0..π · Q10000`;
  $("#descText").textContent = p.description;
  $("#descMeta").innerHTML =
    `indices [${p.indices.join(", ")}]<br>` +
    `6 MZIs · table err (model) ${fmtMetric(p.table_err)}`;
}

function renderProgram() {
  const host = $("#program");
  host.innerHTML = "";
  state.current.indices.forEach((t, i) => {
    const [a, b] = TABLE_PAIR[i];
    const theta = (t / TABLE_SCALE) * Math.PI;
    const design = state.current.angles[i];
    const delta = deg(theta - design);
    const cosQ = Math.round(Math.cos(theta) * Q);
    const sinQ = Math.round(Math.sin(theta) * Q);
    const fill = (t / TABLE_SCALE) * 100;
    const tick = Math.max(0, Math.min(100, (design / Math.PI) * 100));
    const card = el("div", "mzi-card");
    card.style.animationDelay = `${i * 24}ms`;

    const top = el("div", "mzi-top");
    top.append(
      el("span", "mzi-id", `M${i}`),
      el("span", "pair", `(${a},${b})`),
      el("span", "idx mono", `t=${t}`),
      el("span", "angle mono", `${deg(theta).toFixed(2)}°`)
    );

    const bottom = el("div", "mzi-bottom");
    const track = el("div", "track");
    track.append(
      el("div", "fill", null).style.setProperty("width", `${fill}%`),
      el("div", "tick", null).style.setProperty("left", `${tick}%`)
    );
    bottom.append(
      track,
      el("span", "mzi-q mono", `cos ${cosQ} · sin ${sinQ}`)
    );

    const designLine = el("div", "design-line");
    designLine.append(
      el(
        "span",
        "",
        `design θ ${deg(design).toFixed(2)}° · ${rad(design).toFixed(4)} rad`
      ),
      el(
        "span",
        `delta mono${Math.abs(delta) < 0.0001 ? " muted" : ""}`,
        `Δ ${delta >= 0 ? "+" : ""}${delta.toFixed(4)}°`
      )
    );

    card.append(top, bottom, designLine);
    host.appendChild(card);
  });
}

function renderMatrix(host, matrix, opts) {
  const {
    max = 1,
    showValues = false,
    compact = false,
    extraClass = "",
    label = "",
    values = null,
    titleCell = null,
    onSelect = null,
  } = opts;

  host.innerHTML = "";
  const grid = el("div", "matrix" + (compact ? " compact" : "") + (extraClass ? " " + extraClass : ""));
  // The CSS owns the cell size through --cell; the media queries shrink it
  // for narrow viewports.  Do not inline a pixel template here.

  grid.appendChild(el("div", "corner", ""));

  for (let c = 0; c < 4; c++) {
    grid.appendChild(el("div", "col-label", `in ${c}`));
  }

  for (let r = 0; r < 4; r++) {
    grid.appendChild(el("div", "row-label", `out ${r}`));
    for (let c = 0; c < 4; c++) {
      const v = matrix[r][c];
      const btn = el("button", "cell");
      btn.type = "button";
      btn.dataset.r = String(r);
      btn.dataset.c = String(c);
      btn.style.background = colorFor(v, max);
      btn.style.color = textColorFor(v, max);
      if (showValues) btn.textContent = fmtCell(v);
      btn.setAttribute(
        "aria-label",
        `out ${r} in ${c} ${label} ${fmtExact(v)}`
      );

      let title;
      if (titleCell) {
        title = titleCell(r, c, v);
      } else if (values) {
        title =
          `out ${r} ← in ${c}\n` +
          `target ${fmtExact(values.target[r][c])}\n` +
          `table  ${fmtExact(values.table[r][c])}\n` +
          `qsim   ${fmtExact(values.qsim[r][c])}`;
      } else {
        title = `out ${r} ← in ${c}\n${label} ${fmtExact(v)}`;
      }
      btn.title = title;

      if (onSelect) {
        btn.addEventListener("click", () => onSelect(r, c));
      }
      grid.appendChild(btn);
    }
  }

  host.appendChild(grid);
}

function refreshSelection() {
  $$(".cell[data-r]").forEach((cell) => {
    const on =
      Number(cell.dataset.r) === state.selected.r &&
      Number(cell.dataset.c) === state.selected.c;
    cell.classList.toggle("selected", on);
  });
}

function renderCellDetail() {
  const host = $("#cellDetail");
  const { r, c } = state.selected;
  const t = state.target[r][c];
  const tb = state.table[r][c];
  const q = state.qsim[r][c];
  host.innerHTML = `
    <div class="detail-head">
      <span>out ${r} ← in ${c}</span>
      <span class="mono">${escapeHTML(DIFF_INFO[state.diff].label)}</span>
    </div>
    <div class="detail-grid">
      <span class="k">target</span><span class="v">${fmtExact(t)}</span><span></span>
      <span class="k">table</span><span class="v">${fmtExact(tb)}</span><span class="d">${fmtExact(tb - t)}</span>
      <span class="k">qsim</span><span class="v">${fmtExact(q)}</span><span class="d">${fmtExact(q - t)}</span>
      <span class="k">table − qsim</span><span class="v">${fmtExact(tb - q)}</span><span></span>
    </div>
    <div class="detail-note">
      ${escapeHTML(DIFF_INFO[state.diff].hint)}. The target is the exact real SO(4) at the six synthesis angles; the table and qsim use the six table indices.
    </div>
  `;
}

function renderMetrics() {
  const { table, qsim, target } = state;
  const dTT = maxAbs(sub(table, target));
  const dQT = maxAbs(sub(qsim, target));
  const dTQ = maxAbs(sub(table, qsim));
  const tableUnit = maxAbs(
    sub(matMul(transpose(table), table), [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ])
  );
  const qsimUnit = maxAbs(
    sub(matMul(transpose(qsim), qsim), [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ])
  );
  const probT = [0, 1, 2, 3].map((c) =>
    table.reduce((s, row) => s + row[c] * row[c], 0)
  );
  const probQ = [0, 1, 2, 3].map((c) =>
    qsim.reduce((s, row) => s + row[c] * row[c], 0)
  );
  const probDev = Math.max(
    ...probT.map((v) => Math.abs(v - 1)),
    ...probQ.map((v) => Math.abs(v - 1))
  );

  state.metrics = {
    tableTarget: dTT,
    qsimTarget: dQT,
    tableQsim: dTQ,
    tableUnit,
    qsimUnit,
    probDev,
  };

  const bar = (v, max) => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  $("#metrics").innerHTML = `
    <div class="metric${dTT > 0.005 ? " warn" : ""}">
      <span>max |table − target|</span>
      <strong>${fmtMetric(dTT)}</strong>
      <div class="bar"><i style="width:${bar(dTT, 0.02)}"></i></div>
    </div>
    <div class="metric">
      <span>max |qsim − target|</span>
      <strong>${fmtMetric(dQT)}</strong>
      <div class="bar"><i style="width:${bar(dQT, 0.02)}"></i></div>
    </div>
    <div class="metric fixed">
      <span>max |table − qsim| · fixed-point</span>
      <strong>${fmtMetric(dTQ)}</strong>
      <div class="bar"><i style="width:${bar(dTQ, 0.001)}"></i></div>
    </div>
    <div class="metric">
      <span>table / qsim unitarity</span>
      <strong>${tableUnit.toExponential(1)} / ${qsimUnit.toExponential(1)}</strong>
      <small>basis-sum deviation ${probDev.toExponential(1)}</small>
    </div>
  `;

  $("#footerMetrics").textContent =
    `table−target ${fmtMetric(dTT)} · qsim−target ${fmtMetric(dQT)} · table−qsim ${fmtMetric(dTQ)}`;
}

function renderHeatmap() {
  const diff = DIFFS[state.diff](state.table, state.qsim, state.target);
  const max = Math.max(1e-15, maxAbs(diff));
  const info = DIFF_INFO[state.diff];

  $("#diffLabel").textContent = info.label;
  $("#diffHint").textContent = info.hint;

  renderMatrix($("#heatmap"), diff, {
    max,
    showValues: true,
    compact: false,
    extraClass: "heatmap-matrix",
    label: info.label,
    titleCell: (r, c, v) =>
      `out ${r} ← in ${c}\n` +
      `${info.label} ${fmtExact(v)}\n` +
      `table ${fmtExact(state.table[r][c])}\n` +
      `target ${fmtExact(state.target[r][c])}\n` +
      `qsim ${fmtExact(state.qsim[r][c])}`,
    onSelect: (r, c) => {
      state.selected = { r, c };
      refreshSelection();
      renderCellDetail();
    },
  });

  $("#legend").innerHTML = `
    <div class="legend-bar"></div>
    <div class="legend-row">
      <span style="text-align:right">−${fmtExact(max)}</span>
      <span style="text-align:center">0</span>
      <span style="text-align:left">+${fmtExact(max)}</span>
    </div>
  `;

  publishState();
}

function renderAmplitudes() {
  renderMatrix($("#targetMatrix"), state.target, {
    max: 1,
    showValues: true,
    compact: false,
    label: "target",
    values: {
      target: state.target,
      table: state.table,
      qsim: state.qsim,
    },
    onSelect: (r, c) => {
      state.selected = { r, c };
      refreshSelection();
      renderCellDetail();
    },
  });

  const trio = $("#matrixTrio");
  trio.innerHTML = "";
  const views = [
    ["target", "Target", state.target],
    ["table", "Table", state.table],
    ["qsim", "Qsim", state.qsim],
  ];
  for (const [key, label, matrix] of views) {
    const card = el("div", "matrix-card");
    card.appendChild(el("div", "mini-head", label));
    const host = el("div");
    renderMatrix(host, matrix, {
      max: 1,
      showValues: false,
      compact: true,
      label: key,
      values: {
        target: state.target,
        table: state.table,
        qsim: state.qsim,
      },
      onSelect: (r, c) => {
        state.selected = { r, c };
        refreshSelection();
        renderCellDetail();
      },
    });
    card.appendChild(host);
    trio.appendChild(card);
  }

  $("#meshIndices").textContent = `indices [${state.current.indices.join(", ")}]`;
}

function renderPreset(index) {
  state.index = index;
  state.current = state.presets[index];
  state.selected = { r: 0, c: 0 };
  state.target = state.current.target.map((row) => row.map(Number));
  state.targetRepro = maxAbs(sub(state.target, meshReal(state.current.angles)));
  if (state.targetRepro > 1e-9) {
    console.warn(`preset ${state.current.id}: target != meshReal(angles)`, state.targetRepro);
  }

  renderChips();
  renderDescription();
  renderProgram();

  // Compute the two 16-amplitude batches before rendering any matrices so
  // the target/table/qsim trio never shows the previous preset.
  state.table = callTable(state.current.indices);
  state.qsim = callQsim(state.current.indices);

  if (typeof state.current.afterBuild === "function") {
    state.current.table_err = state.current.afterBuild();
    renderDescription();
  }

  renderAmplitudes();

  // The target should be the exact real mesh at the six synthesis angles.
  // This is a cheap local sanity check on the generated preset data.
  const repro = maxAbs(sub(state.target, meshReal(state.current.angles)));
  if (repro > 1e-9) {
    console.warn(`preset ${state.current.id}: target != meshReal(angles)`, repro);
  }

  renderMetrics();
  renderHeatmap();
  renderCellDetail();
  refreshSelection();

  document.title = `MZI Studio — ${state.current.label}`;
  publishState();

  if (!$("#designPanel").hidden) syncDesignInputs();
}

function meshReal(angles) {
  const pairs = [[0, 1], [2, 3], [1, 2], [0, 1], [2, 3], [1, 2]];
  let out = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  for (let k = 0; k < 6; k++) {
    const [i, j] = pairs[k];
    const c = Math.cos(angles[k]);
    const s = Math.sin(angles[k]);
    const rot = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ];
    rot[i][i] = c;
    rot[i][j] = -s;
    rot[j][i] = s;
    rot[j][j] = c;
    out = matMul(rot, out);
  }
  return out;
}

function makeCustomPreset(baseAngles) {
  const angles = baseAngles.map((v) => {
    const n = Number(v);
    return Math.max(0, Math.min(Math.PI, Number.isFinite(n) ? n : 0));
  });
  const custom = {
    id: "custom",
    label: "Custom",
    family: "custom",
    description:
      "Your six angles · exact real SO(4) target · table and qsim at the nearest 0..π table indices",
    angles,
    indices: angles.map((t) =>
      Math.round((t / Math.PI) * TABLE_SCALE)
    ),
    table_err: 0,
  };
  custom.afterBuild = () => {
    const exactAtIndices = meshReal(
      custom.indices.map((t) => (t / TABLE_SCALE) * Math.PI)
    );
    return maxAbs(sub(state.table, exactAtIndices));
  };
  return custom;
}

function renderDesignGrid() {
  const host = $("#designGrid");
  if (!host) return;
  host.innerHTML = "";
  TABLE_PAIR.forEach(([a, b], i) => {
    const field = el("label", "design-field");
    field.append(el("span", "design-label", `M${i} · (${a},${b})`));
    const row = el("div", "design-row");
    const input = el("input", "design-input");
    input.type = "number";
    input.id = `designAngle${i}`;
    input.min = "0";
    input.max = "180";
    input.step = "0.1";
    input.inputMode = "decimal";
    input.setAttribute("aria-label", `MZI ${i + 1} angle in degrees`);
    row.append(input, el("span", "design-unit", "°"));
    field.append(row);
    host.appendChild(field);
  });
}

function setDesignMsg(text, ok = false) {
  const msg = $("#designMsg");
  if (!msg) return;
  msg.textContent = text;
  msg.classList.toggle("ok", !!ok);
}

function syncDesignInputs() {
  const angles =
    state.current && Array.isArray(state.current.angles)
      ? state.current.angles
      : Array(6).fill(0);
  angles.forEach((v, i) => {
    const input = $(`#designAngle${i}`);
    if (input) input.value = ((Number(v) * 180) / Math.PI).toFixed(2);
  });
  setDesignMsg(
    `Current preset: ${state.current ? state.current.label : "—"}`,
    false
  );
}

function readDesignAngles() {
  const values = [];
  for (let i = 0; i < 6; i++) {
    const input = $(`#designAngle${i}`);
    const raw = input ? input.value.trim() : "";
    const v = Number(raw);
    if (raw === "" || !Number.isFinite(v) || v < 0 || v > 180) {
      setDesignMsg(`Angle M${i + 1} must be between 0 and 180°.`, false);
      return null;
    }
    values.push(v);
  }
  return values;
}

function setDesignOpen(open) {
  const panel = $("#designPanel");
  const btn = $("#designBtn");
  if (!panel || !btn) return;
  if (open) {
    if (!panel.hidden) return;
    panel.hidden = false;
    syncDesignInputs();
    btn.textContent = "Close design";
    btn.setAttribute("aria-expanded", "true");
  } else {
    panel.hidden = true;
    btn.textContent = "Design";
    btn.setAttribute("aria-expanded", "false");
  }
}

function buildDesign() {
  const deg = readDesignAngles();
  if (!deg) return;
  const angles = deg.map((d) => (d * Math.PI) / 180);
  const indices = angles.map((t) =>
    Math.max(0, Math.min(TABLE_SCALE, Math.round((t / Math.PI) * TABLE_SCALE)))
  );
  const custom = state.presets[state.customIndex];
  if (!custom) return;
  custom.angles = angles;
  custom.indices = indices;
  custom.description = `Your six angles ${deg
    .map((d) => d.toFixed(1))
    .join(" · ")}° · exact real SO(4) target · table/qsim at the nearest 0..π table indices`;
  state.index = state.customIndex;
  setDesignOpen(false);
  renderPreset(state.customIndex);
  showToast(`Custom design · indices [${indices.join(", ")}]`);
}

function publishState() {
  window.__qmesh = {
    ready: true,
    presetId: state.current.id,
    presetLabel: state.current.label,
    indices: state.current.indices.slice(),
    angles: state.current.angles.slice(),
    target: state.target.map((row) => row.slice()),
    table: state.table.map((row) => row.slice()),
    qsim: state.qsim.map((row) => row.slice()),
    diff: state.diff,
    targetRepro: state.targetRepro,
    metrics: { ...state.metrics },
  };
}

/* ---------- wiring ---------- */

async function loadWasm() {
  const imports = {
    env: {
      cos_t: (t) => Math.cos((Math.PI * t) / TABLE_SCALE),
      sin_t: (t) => Math.sin((Math.PI * t) / TABLE_SCALE),
    },
  };
  const res = await fetch("qmesh_studio.wasm", { cache: "no-cache" });
  if (!res.ok) throw new Error(`wasm fetch failed: HTTP ${res.status}`);
  const bytes = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  const ex = instance.exports;
  if (!ex.memory || typeof ex.qmesh_studio_table4 !== "function" || typeof ex.qmesh_studio_qsim4 !== "function") {
    throw new Error("wasm is missing the expected table4/qsim4/memory exports");
  }
  state.exports = ex;
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.remove("show"), 1800);
}

function setupUI() {
  $("#chips").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-preset]");
    if (!btn) return;
    const i = state.presets.findIndex((p) => p.id === btn.dataset.preset);
    if (i >= 0) renderPreset(i);
  });

  $("#diffToggle").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-diff]");
    if (!btn) return;
    state.diff = btn.dataset.diff;
    $$("#diffToggle button").forEach((b) => b.classList.toggle("active", b === btn));
    renderHeatmap();
    renderCellDetail();
  });

  $("#copyBtn").addEventListener("click", async () => {
    const text = state.current.indices.join(", ");
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Indices copied: ${text}`);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast(`Indices copied: ${text}`);
    }
  });

  $("#designBtn").addEventListener("click", () =>
    setDesignOpen($("#designPanel").hidden)
  );
  $("#designClose").addEventListener("click", () => setDesignOpen(false));
  $("#designApply").addEventListener("click", buildDesign);
  $("#designGrid").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      buildDesign();
    }
  });
  $("#designRandom").addEventListener("click", () => {
    const deg = Array.from({ length: 6 }, () => 1 + Math.random() * 178);
    deg.forEach((d, i) => {
      const input = $(`#designAngle${i}`);
      if (input) input.value = d.toFixed(1);
    });
    buildDesign();
  });

  $("#shuffleBtn").addEventListener("click", () => {
    const pool = state.presets.filter((p) => p.family === "random");
    const choices = pool.length ? pool : state.presets;
    let i = state.index;
    if (choices.length > 1) {
      let next = Math.floor(Math.random() * choices.length);
      let guard = 0;
      while (choices[next].id === state.current.id && guard < 20) {
        next = Math.floor(Math.random() * choices.length);
        guard++;
      }
      i = state.presets.findIndex((p) => p.id === choices[next].id);
    }
    renderPreset(i);
    showToast(`Loaded ${state.current.label}`);
  });
}

async function init() {
  try {
    const doc = await fetch("presets.json", { cache: "no-cache" }).then((r) => {
      if (!r.ok) throw new Error(`presets.json fetch failed: HTTP ${r.status}`);
      return r.json();
    });
    state.presets = doc.presets;
    const baseAngles = Array.isArray(state.presets[0]?.angles)
      ? state.presets[0].angles
      : Array(6).fill(0);
    const custom = makeCustomPreset(baseAngles);
    state.customIndex = state.presets.length;
    state.presets.push(custom);
    renderDesignGrid();
    renderChips();
    await loadWasm();
    renderPreset(0);
    const pill = $("#statusPill");
    pill.classList.add("ready");
    $("#statusText").textContent = `wasm ready · ${state.presets.length} presets`;
    window.__qmeshReady = true;
  } catch (err) {
    console.error(err);
    $("#statusPill").classList.add("error");
    $("#statusText").textContent = "studio load failed";
    showToast(`Failed to start the studio: ${err.message}`);
    window.__qmesh = { ready: false, error: String(err.message || err) };
  }
}

setupUI();
init();