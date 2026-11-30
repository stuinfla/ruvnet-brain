// Dark-theme standalone interactive HTML report generator for the Held-Out Novice->Expert Benchmark.
// Zero external CDN dependencies — pure inline SVG, CSS, and client-side JS.

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function renderInteractiveReportHtml(report) {
  const embedded = safeJsonForScript({
    meta: {
      generatedAt: report.generatedAt,
      total: report.total,
      mode: report.mode,
      brainUrl: report.brainUrl,
      cognitumUrl: report.cognitumUrl,
      tiers: report.tiers,
      domains: report.domains,
      summary: report.summary,
      byTier: report.byTier,
      byDomain: report.byDomain,
      matrix: report.matrix,
    },
    rows: report.rows,
  });

  const s = report.summary;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>RuvNet Brain v5.5 vs Cognitum MCP — Novice to Expert Benchmark (${report.total}Q)</title>
<style>
  :root {
    --bg: #070b12; --panel: #0f1623; --panel-2: #151e2e; --border: #233046;
    --text: #e6edf7; --muted: #93a4bd; --brain: #10b981; --cog2: #f59e0b;
    --cog1: #38bdf8; --naive: #f43f5e; --accent: #6366f1;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 24px; background: radial-gradient(circle at top right, #111c33 0%, var(--bg) 55%);
    color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    line-height: 1.5;
  }
  .wrap { max-width: 1360px; margin: 0 auto; }
  header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; margin-bottom: 24px; }
  h1 { margin: 0; font-size: 1.7rem; letter-spacing: -0.02em; }
  .subtitle { color: var(--muted); font-size: 0.92rem; margin-top: 6px; }
  .pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; background: #172338; border: 1px solid var(--border); color: var(--muted); }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-bottom: 22px; }
  .kpi { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 16px 18px; }
  .kpi .label { font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .kpi .val { font-size: 1.9rem; font-weight: 700; margin: 4px 0; }
  .kpi .sub { font-size: 0.82rem; color: var(--muted); }
  .grid2 { display: grid; grid-template-columns: 1.15fr 1fr; gap: 18px; margin-bottom: 22px; }
  @media (max-width: 1080px) { .grid2 { grid-template-columns: 1fr; } }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 18px 20px; }
  .card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 12px; }
  .card-title { font-size: 1.05rem; font-weight: 650; margin: 0; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .btn {
    background: var(--panel-2); color: var(--muted); border: 1px solid var(--border);
    padding: 6px 11px; border-radius: 8px; font-size: 0.8rem; font-weight: 600; cursor: pointer;
  }
  .btn.active, .btn:hover { color: var(--text); border-color: #4f6794; background: #1b2840; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 0.82rem; color: var(--muted); margin-top: 8px; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; vertical-align: middle; }
  .heatmap { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
  .heatmap th, .heatmap td { padding: 8px 8px; border: 1px solid #1b2537; text-align: center; }
  .heatmap th { background: var(--panel-2); color: var(--muted); font-weight: 600; }
  .heatmap td.dom { text-align: left; font-weight: 600; background: #0c121e; color: var(--text); min-width: 170px; }
  .heatmap td.cell { cursor: pointer; transition: transform 0.1s ease; font-weight: 600; }
  .heatmap td.cell:hover { outline: 2px solid #93c5fd; }
  .filters { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; align-items: center; }
  select, input[type="search"] {
    background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
    border-radius: 8px; padding: 7px 10px; font-size: 0.84rem;
  }
  input[type="search"] { flex: 1; min-width: 220px; }
  .tbl-wrap { overflow-x: auto; max-height: 540px; border: 1px solid var(--border); border-radius: 10px; }
  table.qtable { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
  table.qtable th { position: sticky; top: 0; background: var(--panel-2); text-align: left; padding: 10px; color: var(--muted); border-bottom: 1px solid var(--border); z-index: 2; white-space: nowrap; }
  table.qtable td { padding: 10px; border-bottom: 1px solid #182233; vertical-align: top; }
  table.qtable td:first-child { white-space: nowrap; }
  table.qtable tr.qrow { cursor: pointer; }
  table.qtable tr.qrow:hover { background: #141e30; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 0.74rem; font-weight: 700; white-space: nowrap; }
  .pass { background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16,185,129,0.35); }
  .miss { background: rgba(244, 63, 94, 0.15); color: #fda4af; border: 1px solid rgba(244,63,94,0.35); }
  .drawer { margin-top: 14px; background: #0b111d; border: 1px solid #304160; border-radius: 12px; padding: 16px; display: none; }
  .drawer.open { display: block; }
  .drawer-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 14px; margin-top: 10px; }
  .box { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px; font-size: 0.82rem; }
  .kw { display: inline-block; margin: 2px 4px 2px 0; padding: 2px 6px; border-radius: 5px; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.75rem; }
  .kw.ok { background: rgba(16,185,129,0.18); color: #6ee7b7; }
  .kw.no { background: rgba(244,63,94,0.18); color: #fda4af; }
  pre.snip { white-space: pre-wrap; word-break: break-word; background: #070b12; padding: 8px; border-radius: 6px; border: 1px solid #1e2a3e; max-height: 180px; overflow: auto; font-size: 0.76rem; color: #c7d4e8; }
  .tooltip { position: fixed; pointer-events: none; background: #0c1424; border: 1px solid #41557a; color: var(--text); padding: 8px 11px; border-radius: 8px; font-size: 0.78rem; box-shadow: 0 10px 25px rgba(0,0,0,0.45); display: none; z-index: 50; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>RuvNet Brain v5.5 Hosted MCP vs Cognitum MCP — Novice → Expert</h1>
      <div class="subtitle">
        Anti-overfit held-out benchmark (${report.total} questions across 4 fluency tiers × 7 domains) ·
        Hosted Brain: <code>${escHtml(report.brainUrl)}</code> · Cognitum MCP: <code>${escHtml(report.cognitumUrl)}</code>
      </div>
    </div>
    <div>
      <span class="pill">${escHtml(report.mode.toUpperCase())} · ${escHtml(report.generatedAt)}</span>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi">
      <div class="label">RuvNet Brain v5.5 Hosted</div>
      <div class="val" style="color:var(--brain)">${s.brain.avgScore}%</div>
      <div class="sub">${s.brain.passed}/${report.total} pass (${s.brain.passRate}%) · p50 ${s.brain.p50Ms}ms · p95 ${s.brain.p95Ms}ms</div>
    </div>
    <div class="kpi">
      <div class="label">Cognitum MCP (2-Step Read)</div>
      <div class="val" style="color:var(--cog2)">${s.cognitum2.avgScore}%</div>
      <div class="sub">${s.cognitum2.passed}/${report.total} pass (${s.cognitum2.passRate}%) · p50 ${s.cognitum2.p50Ms}ms · p95 ${s.cognitum2.p95Ms}ms</div>
    </div>
    <div class="kpi">
      <div class="label">Cognitum MCP (1-Step Snippet)</div>
      <div class="val" style="color:var(--cog1)">${s.cognitum1.avgScore}%</div>
      <div class="sub">${s.cognitum1.passed}/${report.total} pass (${s.cognitum1.passRate}%) · p50 ${s.cognitum1.p50Ms}ms · p95 ${s.cognitum1.p95Ms}ms</div>
    </div>
    <div class="kpi">
      <div class="label">Naive RAG Baseline (200c Raw TF-IDF)</div>
      <div class="val" style="color:var(--naive)">${s.naive.avgScore}%</div>
      <div class="sub">${s.naive.passed}/${report.total} pass (${s.naive.passRate}%) · no concept bridge / no rerank</div>
    </div>
  </section>

  <section class="grid2">
    <div class="card">
      <div class="card-head">
        <h2 class="card-title">Chart 1 — Fluency Progression (Novice → Builder → Developer → Expert)</h2>
        <div class="controls">
          <label class="btn" style="display:flex;align-items:center;gap:6px;">
            <input type="checkbox" id="toggleCog1" checked /> Show 1-Step Cognitum
          </label>
        </div>
      </div>
      <div id="chart1"></div>
      <div class="legend">
        <span><i class="dot" style="background:var(--brain)"></i>RuvNet Brain v5.5 Hosted MCP</span>
        <span><i class="dot" style="background:var(--cog2)"></i>Cognitum MCP (Fair 2-Step: search + read)</span>
        <span><i class="dot" style="background:var(--cog1)"></i>Cognitum MCP (1-Step snippet)</span>
        <span><i class="dot" style="background:var(--naive)"></i>Naive RAG Baseline</span>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2 class="card-title">Chart 2 — 7-Domain × 4-Tier Completeness Heatmap</h2>
        <div class="controls" id="heatModes">
          <button class="btn active" data-mode="brain">Brain v5.5</button>
          <button class="btn" data-mode="cog2">Cognitum 2-Step</button>
          <button class="btn" data-mode="delta">Delta (Brain − Cog)</button>
          <button class="btn" data-mode="naive">Naive RAG</button>
        </div>
      </div>
      <div id="heatmapWrap"></div>
      <div class="subtitle" style="margin-top:8px;">Click any cell to filter the Weak-Spot & Question Inspector below.</div>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <h2 class="card-title">Weak-Spot &amp; Question Inspector (Click Any Row for Full Evidence)</h2>
      <div class="controls" id="quickFilters">
        <button class="btn active" data-filter="brain-miss">Brain Weak Spots</button>
        <button class="btn" data-filter="cog2-miss">Cognitum Weak Spots</button>
        <button class="btn" data-filter="both-miss">Both Missed</button>
        <button class="btn" data-filter="all">All Questions</button>
      </div>
    </div>
    <div class="filters">
      <select id="tierFilter"><option value="all">All Tiers</option></select>
      <select id="domainFilter"><option value="all">All Domains</option></select>
      <input type="search" id="searchBox" placeholder="Filter by query, ID, repo, or keyword..." />
      <span class="pill" id="rowCount">0 rows</span>
    </div>
    <div class="tbl-wrap">
      <table class="qtable">
        <thead>
          <tr>
            <th>ID</th><th>Tier / Domain</th><th>Question</th>
            <th>Brain v5.5</th><th>Cognitum 2-Step</th><th>Cognitum 1-Step</th><th>Naive RAG</th>
          </tr>
        </thead>
        <tbody id="qBody"></tbody>
      </table>
    </div>
    <div id="detailDrawer" class="drawer"></div>
  </section>
</div>
<div id="tooltip" class="tooltip"></div>

<script>
const DATA = ${embedded};
const TIER_LABELS = { novice: 'Novice', builder: 'Builder', developer: 'Developer', expert: 'Expert' };
const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

let heatMode = 'brain';
let quickFilter = 'brain-miss';
let activeId = null;

function drawChart1() {
  const showCog1 = document.getElementById('toggleCog1').checked;
  const W = 640, H = 315, pad = { t: 26, r: 30, b: 44, l: 52 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const tiers = DATA.meta.tiers;
  const xOf = (i) => pad.l + 28 + (i / (tiers.length - 1)) * (iw - 56);
  const yOf = (v) => pad.t + ih - (Math.max(0, Math.min(100, v)) / 100) * ih;

  const series = [
    { key: 'brain', label: 'RuvNet Brain v5.5 Hosted', color: '#10b981', dash: '', get: (t) => DATA.meta.byTier[t].brain },
    { key: 'cognitum2', label: 'Cognitum MCP 2-Step', color: '#f59e0b', dash: '', get: (t) => DATA.meta.byTier[t].cognitum2 },
    ...(showCog1 ? [{ key: 'cognitum1', label: 'Cognitum MCP 1-Step', color: '#38bdf8', dash: '5 4', get: (t) => DATA.meta.byTier[t].cognitum1 }] : []),
    { key: 'naive', label: 'Naive RAG Baseline', color: '#f43f5e', dash: '3 4', get: (t) => DATA.meta.byTier[t].naive },
  ];

  let grid = '';
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = yOf(pct);
    grid += \`<line x1="\${pad.l}" y1="\${y}" x2="\${W - pad.r}" y2="\${y}" stroke="#1c273b" stroke-width="1"/>\` +
            \`<text x="\${pad.l - 10}" y="\${y + 4}" text-anchor="end" fill="#93a4bd" font-size="11">\${pct}%</text>\`;
  }
  tiers.forEach((t, i) => {
    const x = xOf(i);
    grid += \`<line x1="\${x}" y1="\${pad.t}" x2="\${x}" y2="\${H - pad.b}" stroke="#141d2e" stroke-width="1"/>\` +
            \`<text x="\${x}" y="\${H - 16}" text-anchor="middle" fill="#cbd5e1" font-size="12" font-weight="600">\${TIER_LABELS[t]}</text>\`;
  });

  // Compute non-overlapping label Y positions per X column
  const labelPositions = new Map();
  tiers.forEach((t, i) => {
    const col = series.map((s) => ({ key: s.key, score: s.get(t).avgScore, y: yOf(s.get(t).avgScore) - 10 }));
    col.sort((a, b) => a.y - b.y);
    for (let j = 1; j < col.length; j += 1) {
      if (col[j].y - col[j - 1].y < 14) col[j].y = col[j - 1].y + 14;
    }
    for (const c of col) labelPositions.set(\`\${c.key}|\${t}\`, Math.max(14, Math.min(H - pad.b - 6, c.y)));
  });

  let paths = '', dots = '';
  for (const s of series) {
    const pts = tiers.map((t, i) => [xOf(i), yOf(s.get(t).avgScore), s.get(t), t]);
    const d = pts.map((p, i) => \`\${i === 0 ? 'M' : 'L'}\${p[0].toFixed(1)},\${p[1].toFixed(1)}\`).join(' ');
    paths += \`<path d="\${d}" fill="none" stroke="\${s.color}" stroke-width="3" \${s.dash ? \`stroke-dasharray="\${s.dash}"\` : ''} stroke-linecap="round"/>\`;
    for (const [cx, cy, stat, tier] of pts) {
      const ly = labelPositions.get(\`\${s.key}|\${tier}\`) ?? (cy - 10);
      dots += \`<circle cx="\${cx.toFixed(1)}" cy="\${cy.toFixed(1)}" r="5.5" fill="\${s.color}" stroke="#070b12" stroke-width="2" class="chart-pt" data-tip="\${esc(s.label)} · \${TIER_LABELS[tier]}: \${stat.avgScore}% (\${stat.passed}/\${stat.total} pass, p50 \${stat.p50Ms}ms)"/>\`;
      dots += \`<text x="\${(cx + (s.key === 'naive' ? 16 : 0)).toFixed(1)}" y="\${ly.toFixed(1)}" text-anchor="middle" fill="\${s.color}" stroke="#0f1623" stroke-width="4" paint-order="stroke" font-size="11" font-weight="700">\${stat.avgScore}%</text>\`;
    }
  }

  document.getElementById('chart1').innerHTML = \`<svg viewBox="0 0 \${W} \${H}" style="width:100%;height:auto;display:block">\${grid}\${paths}\${dots}</svg>\`;
  const tip = document.getElementById('tooltip');
  document.querySelectorAll('.chart-pt').forEach((el) => {
    el.addEventListener('mousemove', (e) => {
      tip.textContent = el.dataset.tip;
      tip.style.display = 'block';
      tip.style.left = (e.clientX + 12) + 'px';
      tip.style.top = (e.clientY - 28) + 'px';
    });
    el.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
  });
}

function cellColor(val, mode) {
  if (mode === 'delta') {
    const clamped = Math.max(-100, Math.min(100, val));
    if (clamped >= 0) return \`rgba(16, 185, 129, \${0.12 + (clamped / 100) * 0.52})\`;
    return \`rgba(245, 158, 11, \${0.12 + (Math.abs(clamped) / 100) * 0.52})\`;
  }
  const alpha = 0.10 + (Math.max(0, Math.min(100, val)) / 100) * 0.55;
  if (mode === 'brain') return \`rgba(16, 185, 129, \${alpha})\`;
  if (mode === 'cog2') return \`rgba(245, 158, 11, \${alpha})\`;
  return \`rgba(244, 63, 94, \${alpha})\`;
}

function drawHeatmap() {
  const tiers = DATA.meta.tiers;
  const domains = DATA.meta.domains;
  let html = '<table class="heatmap"><thead><tr><th>Domain</th>' +
    tiers.map((t) => \`<th>\${TIER_LABELS[t]}</th>\`).join('') + '<th>Overall</th></tr></thead><tbody>';

  for (const dom of domains) {
    html += \`<tr><td class="dom">\${esc(dom)}</td>\`;
    for (const t of tiers) {
      const cell = DATA.meta.matrix[dom]?.[t];
      const val = !cell ? 0 : heatMode === 'brain' ? cell.brain.avgScore : heatMode === 'cog2' ? cell.cognitum2.avgScore : heatMode === 'naive' ? cell.naive.avgScore : (cell.brain.avgScore - cell.cognitum2.avgScore);
      const txt = heatMode === 'delta' ? \`\${val > 0 ? '+' : ''}\${val}%\` : \`\${val}%\`;
      html += \`<td class="cell" style="background:\${cellColor(val, heatMode)}" data-tier="\${t}" data-domain="\${esc(dom)}">\${txt}</td>\`;
    }
    const dStat = DATA.meta.byDomain[dom];
    const dVal = heatMode === 'brain' ? dStat.brain.avgScore : heatMode === 'cog2' ? dStat.cognitum2.avgScore : heatMode === 'naive' ? dStat.naive.avgScore : (dStat.brain.avgScore - dStat.cognitum2.avgScore);
    const dTxt = heatMode === 'delta' ? \`\${dVal > 0 ? '+' : ''}\${dVal}%\` : \`\${dVal}%\`;
    html += \`<td class="cell" style="background:\${cellColor(dVal, heatMode)}" data-tier="all" data-domain="\${esc(dom)}">\${dTxt}</td></tr>\`;
  }
  html += '</tbody></table>';
  document.getElementById('heatmapWrap').innerHTML = html;
  document.querySelectorAll('#heatmapWrap td.cell').forEach((td) => {
    td.addEventListener('click', () => {
      document.getElementById('tierFilter').value = td.dataset.tier;
      document.getElementById('domainFilter').value = td.dataset.domain;
      quickFilter = 'all';
      document.querySelectorAll('#quickFilters .btn').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
      renderTable();
    });
  });
}

function renderDrawer(row) {
  const drawer = document.getElementById('detailDrawer');
  if (!row) { drawer.classList.remove('open'); return; }
  const kws = (res) => row.expectedKeywords.map((k) => {
    const ok = (res.matchedKeywords || []).includes(k);
    return \`<span class="kw \${ok ? 'ok' : 'no'}">\${ok ? '✓' : '✗'} \${esc(k)}</span>\`;
  }).join('');
  drawer.innerHTML = \`
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
      <div><strong>\${esc(row.id)}</strong> · <span class="pill">\${TIER_LABELS[row.tier]}</span> · <span class="pill">\${esc(row.domain)}</span></div>
      <button class="btn" id="closeDrawer">Close</button>
    </div>
    <p style="margin:10px 0 6px;font-size:0.96rem;font-weight:600;">\${esc(row.query)}</p>
    <div style="font-size:0.8rem;color:var(--muted);">Expected repos/URIs: <code>\${esc(row.expectedRepos.join(', '))}</code></div>
    <div class="drawer-grid">
      <div class="box">
        <strong style="color:var(--brain)">RuvNet Brain v5.5 (\${row.brain.score}% · \${row.brain.latencyMs}ms)</strong>
        <div style="margin:6px 0;">Matched repos: <code>\${esc((row.brain.matchedRepos || []).join(', ') || 'none')}</code> · evidence: <code>\${esc(row.brain.evidenceGrade || 'n/a')}</code></div>
        <div>\${kws(row.brain)}</div>
        <pre class="snip">\${esc(row.brain.snippet || '(empty)')}</pre>
      </div>
      <div class="box">
        <strong style="color:var(--cog2)">Cognitum MCP 2-Step (\${row.cognitum2.score}% · \${row.cognitum2.latencyMs}ms)</strong>
        <div style="margin:6px 0;">1-Step: \${row.cognitum1.score}% · URIs: <code>\${esc((row.cognitum2.matchedRepos || []).join(', ') || 'none')}</code></div>
        <div>\${kws(row.cognitum2)}</div>
        <pre class="snip">\${esc(row.cognitum2.snippet || '(empty)')}</pre>
      </div>
      <div class="box">
        <strong style="color:var(--naive)">Naive RAG Baseline (\${row.naive.score}%)</strong>
        <div style="margin:6px 0;">Matched repos: <code>\${esc((row.naive.matchedRepos || []).join(', ') || 'none')}</code></div>
        <div>\${kws(row.naive)}</div>
        <pre class="snip">\${esc(row.naive.snippet || '(empty)')}</pre>
      </div>
    </div>\`;
  drawer.classList.add('open');
  document.getElementById('closeDrawer').onclick = () => { activeId = null; drawer.classList.remove('open'); };
}

function renderTable() {
  const tier = document.getElementById('tierFilter').value;
  const domain = document.getElementById('domainFilter').value;
  const q = document.getElementById('searchBox').value.trim().toLowerCase();

  const filtered = DATA.rows.filter((r) => {
    if (tier !== 'all' && r.tier !== tier) return false;
    if (domain !== 'all' && r.domain !== domain) return false;
    if (quickFilter === 'brain-miss' && r.brain.pass) return false;
    if (quickFilter === 'cog2-miss' && r.cognitum2.pass) return false;
    if (quickFilter === 'both-miss' && (r.brain.pass || r.cognitum2.pass)) return false;
    if (q) {
      const hay = [r.id, r.query, r.domain, r.tier, ...r.expectedRepos, ...r.expectedKeywords].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  document.getElementById('rowCount').textContent = \`\${filtered.length} / \${DATA.rows.length} rows\`;
  const badge = (res) => \`<span class="badge \${res.pass ? 'pass' : 'miss'}">\${res.pass ? 'PASS' : 'MISS'} \${res.score}%</span>\`;
  document.getElementById('qBody').innerHTML = filtered.map((r) => \`
    <tr class="qrow" data-id="\${esc(r.id)}">
      <td><code>\${esc(r.id)}</code></td>
      <td><div>\${TIER_LABELS[r.tier]}</div><div style="color:var(--muted);font-size:0.76rem">\${esc(r.domain)}</div></td>
      <td>\${esc(r.query)}</td>
      <td>\${badge(r.brain)}<div style="color:var(--muted);font-size:0.75rem">\${r.brain.latencyMs}ms · \${esc(r.brain.topRepo || '—')}</div></td>
      <td>\${badge(r.cognitum2)}<div style="color:var(--muted);font-size:0.75rem">\${r.cognitum2.latencyMs}ms · \${esc(r.cognitum2.topRepo || '—')}</div></td>
      <td>\${badge(r.cognitum1)}</td>
      <td>\${badge(r.naive)}</td>
    </tr>\`).join('');

  document.querySelectorAll('#qBody tr.qrow').forEach((tr) => {
    tr.onclick = () => {
      activeId = tr.dataset.id;
      renderDrawer(DATA.rows.find((x) => x.id === activeId));
    };
  });
}

(function init() {
  const tf = document.getElementById('tierFilter');
  DATA.meta.tiers.forEach((t) => tf.add(new Option(TIER_LABELS[t], t)));
  const df = document.getElementById('domainFilter');
  DATA.meta.domains.forEach((d) => df.add(new Option(d, d)));

  document.getElementById('toggleCog1').onchange = drawChart1;
  document.querySelectorAll('#heatModes .btn').forEach((b) => {
    b.onclick = () => {
      heatMode = b.dataset.mode;
      document.querySelectorAll('#heatModes .btn').forEach((x) => x.classList.toggle('active', x === b));
      drawHeatmap();
    };
  });
  document.querySelectorAll('#quickFilters .btn').forEach((b) => {
    b.onclick = () => {
      quickFilter = b.dataset.filter;
      document.querySelectorAll('#quickFilters .btn').forEach((x) => x.classList.toggle('active', x === b));
      renderTable();
    };
  });
  tf.onchange = renderTable;
  df.onchange = renderTable;
  document.getElementById('searchBox').oninput = renderTable;

  drawChart1();
  drawHeatmap();
  renderTable();
})();
</script>
</body>
</html>
`;
}
