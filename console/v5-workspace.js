/* v5-workspace.js — RuvNet Brain v5.0 / ruPro On-Ramp Console panels
 * Renders:
 *   1. Proactive Codebase & ruPro Technology Translator (/api/proactive)
 *   2. Cross-Host AgentDB Project Lifecycle (/api/lifecycle + /api/lifecycle/checkpoint)
 *   3. Markdown Auto-Currency & Safe Dead-Code Hygiene (/api/hygiene/scan + /api/hygiene/docs + /api/hygiene/clean)
 * Self-contained, non-invasive module so existing app.js and ux-qe contracts stay 100% green.
 */
(function () {
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function consoleToken() {
    return (typeof window !== 'undefined' && typeof window.__CONSOLE_TOKEN__ === 'string')
      ? window.__CONSOLE_TOKEN__
      : '';
  }

  async function apiGet(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  async function apiPost(url, body) {
    const token = consoleToken();
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Console-Token': token,
      },
      body: JSON.stringify({ token, ...body }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  const ARCH_LAYERS = [
    {
      id: 'knowledge', label: 'Knowledge & Vector Search',
      wiredKeys: ['ruvector', 'agenticow', 'rulake'],
      recMatch: /\brvf\b|\bhnsw\b|\bgnn\b|\bgraph\b|\bmincut\b|\bsolver\b|\brulake\b|vector\s*(db|store|search)|knowledge\s*graph/i,
      defaultGap: { title: 'Local Semantic Vector Store (RuVector RVF)', why: 'Replace cloud vector DBs with one portable sub-millisecond .rvf file.', cmd: 'npm i @ruvector/rvf' },
    },
    {
      id: 'memory', label: 'Shared Agent Memory & Learning',
      wiredKeys: ['agentdb', 'rsi', 'sona'],
      recMatch: /agentdb|\bmemory\b|\bsona\b|\bewc\b|\brsi\b|\blearn/i,
      defaultGap: { title: 'Persistent Cross-Host Memory (AgentDB)', why: 'Keep decisions, lessons, and context alive across Claude Code, Codex, and Antigravity.', cmd: 'npx agentdb@latest init .swarm/memory.db' },
    },
    {
      id: 'routing', label: 'LLM Routing & Typed Decisions',
      wiredKeys: ['router', 'metaharness'],
      recMatch: /typesafe|dspy|typed\s*llm|rout|model|harness|json/i,
      defaultGap: { title: 'Smart Model Routing & Typed LLM Contracts', why: 'Route routine tasks to fast/cheap models and validate LLM outputs with typed schemas.', cmd: 'npm i @ruvector/typesafe' },
    },
    {
      id: 'security', label: 'Security & Prompt Guardrails',
      wiredKeys: ['aidefence', 'aimds'],
      recMatch: /aimds|aidefence|security|injection|pii|secret/i,
      defaultGap: { title: 'AIMDS Boundary Shield (@claude-flow/aidefence)', why: 'Block prompt injection, secret leaks, and unsafe tool calls at every boundary.', cmd: 'npx @claude-flow/aidefence@latest init' },
    },
    {
      id: 'orchestration', label: 'Multi-Agent Swarms & Quality',
      wiredKeys: ['ruflo', 'agenticQe', 'sparc'],
      recMatch: /ruflo|swarm|qe|test|sparc|orchestr/i,
      defaultGap: { title: 'Coordinated Swarms & Agentic QE (Ruflo)', why: 'Coordinate specialized agents in isolated scopes with automated quality gates.', cmd: 'ruflo swarm init --topology hierarchical' },
    },
  ];

  const WIRED_META = {
    ruvector: { name: 'RuVector (.rvf)', role: 'Sub-millisecond local vector search & portable knowledge stores' },
    agentdb: { name: 'AgentDB', role: 'Persistent cross-host memory & ratified lessons across editors' },
    aidefence: { name: 'AIMDS / AIDefence', role: 'Prompt-injection, skill-install & secret-leak boundary protection' },
    router: { name: 'MetaHarness Router', role: 'Smart model tiering keeping routine tasks off Frontier quotas' },
    agenticow: { name: 'AgenticOW', role: '162-byte copy-on-write vector branching for safe experiments' },
    ruflo: { name: 'Ruflo Swarms', role: 'Hierarchical multi-agent coordination & lifecycle hooks' },
    rsi: { name: 'RSI Self-Improvement', role: 'Measured feedback loops that improve routing & recall over time' },
    agenticQe: { name: 'Agentic QE', role: 'Automated quality engineering, test coverage & release gates' },
  };

  function renderProactive(data) {
    const chip = document.getElementById('v5-proactive-chip');
    const out = document.getElementById('v5-proactive-body');
    if (!out) return;
    if (!data || !data.ok) {
      if (chip) chip.textContent = 'idle';
      out.innerHTML = `<p class="fineprint">No project source files detected in this directory yet.</p>`;
      return;
    }
    const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
    const wiredList = Array.isArray(data.alreadyIntegrated) ? data.alreadyIntegrated : [];
    const wiredSet = new Set(wiredList.map((w) => String(w).toLowerCase()));
    const scannedCount = data.fileCount ?? data.scannedFiles ?? 0;
    if (chip) chip.textContent = `${wiredList.length} wired · ${recs.length} upgrade${recs.length === 1 ? '' : 's'} · ${scannedCount} files`;

    // Map recommendations into their architectural layers (match title first so broad prose never misfiles a tool)
    const recLayerId = recs.map((r) => {
      const titleText = String(r.title || '');
      const fullText = `${titleText} ${r.whyItFits || ''} ${r.nextAction || ''}`;
      const byTitle = ARCH_LAYERS.find((l) => l.recMatch.test(titleText));
      if (byTitle) return byTitle.id;
      const byFull = ARCH_LAYERS.find((l) => l.recMatch.test(fullText));
      return byFull ? byFull.id : null;
    });
    const usedRecIdx = new Set();
    const layerHtml = ARCH_LAYERS.map((layer) => {
      const present = layer.wiredKeys.filter((k) => wiredSet.has(k.toLowerCase()));
      const matchedRecs = recs.filter((r, idx) => {
        if (usedRecIdx.has(idx)) return false;
        if (recLayerId[idx] === layer.id) { usedRecIdx.add(idx); return true; }
        return false;
      });
      const wiredCards = present.map((k) => {
        const meta = WIRED_META[k] || { name: k, role: 'Active RuvNet capability detected in your codebase' };
        return `<button type="button" class="v5-arch-node is-wired" data-arch-kind="wired" data-arch-title="${esc(meta.name)}" data-arch-layer="${esc(layer.label)}" data-arch-desc="${esc(meta.role)}">
          <span class="v5-arch-check" aria-hidden="true">✓</span>
          <span class="v5-arch-node-txt"><strong>${esc(meta.name)}</strong><small>${esc(meta.role)}</small></span>
        </button>`;
      }).join('');
      const gapCards = matchedRecs.map((r) => `
        <button type="button" class="v5-arch-node is-gap" data-arch-kind="gap" data-arch-title="${esc(r.title)}" data-arch-layer="${esc(layer.label)}" data-arch-desc="${esc(r.whyItFits || '')}" data-arch-evidence="${esc((r.evidence || []).join(' · '))}" data-arch-cmd="${esc(r.nextAction || '')}">
          <span class="v5-arch-plus" aria-hidden="true">+</span>
          <span class="v5-arch-node-txt"><strong>Upgrade Opportunity: ${esc(r.title)}</strong><small>${esc((r.evidence || [])[0] || r.whyItFits || '')}</small></span>
          <span class="chip tone-amber">score ${esc(r.score)}</span>
        </button>`).join('');
      const emptyGap = (!present.length && !matchedRecs.length)
        ? `<button type="button" class="v5-arch-node is-open" data-arch-kind="gap" data-arch-title="${esc(layer.defaultGap.title)}" data-arch-layer="${esc(layer.label)}" data-arch-desc="${esc(layer.defaultGap.why)}" data-arch-cmd="${esc(layer.defaultGap.cmd)}">
            <span class="v5-arch-plus" aria-hidden="true">+</span>
            <span class="v5-arch-node-txt"><strong>Not wired yet: ${esc(layer.defaultGap.title)}</strong><small>${esc(layer.defaultGap.why)}</small></span>
          </button>`
        : '';
      return `
        <div class="v5-arch-layer">
          <div class="v5-arch-layer-head">
            <span class="v5-arch-layer-name">${esc(layer.label)}</span>
            <span class="v5-arch-layer-badge ${present.length && !matchedRecs.length ? 'is-ok' : matchedRecs.length ? 'is-gap' : ''}">
              ${present.length ? `✓ ${present.length} wired` : 'Open slot'}${matchedRecs.length ? ` · +${matchedRecs.length} upgrade` : ''}
            </span>
          </div>
          <div class="v5-arch-nodes">${wiredCards}${gapCards}${emptyGap}</div>
        </div>`;
    }).join('');

    const remainingRecs = recs.filter((_, idx) => !usedRecIdx.has(idx));
    const extraRecHtml = remainingRecs.length ? `
      <div class="v5-arch-layer">
        <div class="v5-arch-layer-head"><span class="v5-arch-layer-name">Additional Recommended Upgrades</span><span class="v5-arch-layer-badge is-gap">+${remainingRecs.length} upgrade</span></div>
        <div class="v5-arch-nodes">${remainingRecs.map((r) => `
          <button type="button" class="v5-arch-node is-gap" data-arch-kind="gap" data-arch-title="${esc(r.title)}" data-arch-layer="Additional Upgrades" data-arch-desc="${esc(r.whyItFits || '')}" data-arch-evidence="${esc((r.evidence || []).join(' · '))}" data-arch-cmd="${esc(r.nextAction || '')}">
            <span class="v5-arch-plus" aria-hidden="true">+</span>
            <span class="v5-arch-node-txt"><strong>${esc(r.title)}</strong><small>${esc(r.whyItFits || '')}</small></span>
            <span class="chip tone-amber">score ${esc(r.score)}</span>
          </button>`).join('')}</div>
      </div>` : '';

    const archHeader = `
      <div class="v5-arch-blueprint" id="v5-arch-blueprint">
        <div class="v5-arch-top">
          <div>
            <h3 class="v5-arch-heading">Your Project Architecture: <code>${esc(data.project || 'this workspace')}</code></h3>
            <p class="fineprint" style="margin:2px 0 0;">Scanned <b>${esc(scannedCount)}</b> source files — green checks are already live in your codebase; amber slots show high-value gaps and where they fit. Click any block to inspect.</p>
          </div>
          <div class="v5-arch-summary-pills">
            <span class="chip tone-green">✓ ${esc(wiredList.length)} wired</span>
            <span class="chip ${recs.length ? 'tone-amber' : 'tone-green'}">${recs.length ? `+ ${esc(recs.length)} gap${recs.length === 1 ? '' : 's'} spotted` : '✓ No major gaps'}</span>
          </div>
        </div>
        <div class="v5-arch-grid">${layerHtml}${extraRecHtml}</div>
        <div class="v5-arch-inspector" id="v5-arch-inspector" aria-live="polite">
          <p class="fineprint" style="margin:0;">Click any green wired module or amber upgrade slot above to see exact files in your repo, why it matters, and a safe first step.</p>
        </div>
      </div>`;

    const bpSteps = Array.isArray(data.blueprint?.steps) ? data.blueprint.steps : [];
    const bpHtml = bpSteps.length
      ? `<details class="v5-blueprint rnb-expert-details" style="margin-top:14px;padding:12px 14px;border:1px dashed var(--border,#cbd5e1);border-radius:10px;">
          <summary style="cursor:pointer;font-weight:700;">Ordered Implementation Blueprint (${esc(bpSteps.length)} step${bpSteps.length === 1 ? '' : 's'})</summary>
          <ol style="margin:10px 0 0;padding-left:20px;">${bpSteps.map((s) => `
            <li style="margin:8px 0;">
              <b>[${esc(s.layer || 'core')}] ${esc(s.capability)}</b> — <code>${esc(s.command)}</code>
              <button type="button" class="v5-copy-cmd" data-cmd="${esc(s.command)}" style="margin-left:6px;font-size:11px;padding:2px 8px;cursor:pointer;">Copy</button>
              ${s.plainEnglish ? `<div class="fineprint">${esc(s.plainEnglish)}</div>` : ''}
              ${s.verify ? `<div class="fineprint">Verify: <code>${esc(s.verify)}</code></div>` : ''}
              ${s.undo ? `<div class="fineprint">Safe undo: <code>${esc(s.undo)}</code></div>` : ''}
            </li>`).join('')}</ol>
        </details>`
      : '';

    out.innerHTML = `${archHeader}${bpHtml}`;

    const inspector = out.querySelector('#v5-arch-inspector');
    const selectNode = (btn) => {
      out.querySelectorAll('.v5-arch-node.is-selected').forEach((n) => n.classList.remove('is-selected'));
      btn.classList.add('is-selected');
      const kind = btn.getAttribute('data-arch-kind');
      const title = btn.getAttribute('data-arch-title') || '';
      const layer = btn.getAttribute('data-arch-layer') || '';
      const desc = btn.getAttribute('data-arch-desc') || '';
      const ev = btn.getAttribute('data-arch-evidence') || '';
      const cmd = btn.getAttribute('data-arch-cmd') || '';
      if (!inspector) return;
      inspector.innerHTML = `
        <div class="v5-arch-ins-head">
          <span class="chip ${kind === 'wired' ? 'tone-green' : 'tone-amber'}">${kind === 'wired' ? '✓ Active in your app' : '+ Upgrade Opportunity'}</span>
          <span class="fineprint">${esc(layer)}</span>
        </div>
        <h4 style="margin:6px 0 4px;font-size:15px;">${esc(title)}</h4>
        <p style="margin:0 0 6px;">${esc(desc)}</p>
        ${ev ? `<p class="fineprint" style="margin:4px 0;"><b>Observed in your code:</b> ${esc(ev)}</p>` : ''}
        ${cmd ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;"><code>${esc(cmd)}</code><button type="button" class="btn btn-ghost btn-sm v5-copy-cmd" data-cmd="${esc(cmd)}">Copy first step</button></div>` : ''}`;
      inspector.querySelectorAll('.v5-copy-cmd').forEach(wireCopyBtn);
    };
    const wireCopyBtn = (btn) => {
      btn.addEventListener('click', async () => {
        const cmd = btn.getAttribute('data-cmd') || '';
        try {
          await navigator.clipboard.writeText(cmd);
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
        } catch { btn.textContent = 'Copy failed'; }
      });
    };
    out.querySelectorAll('.v5-arch-node').forEach((btn) => btn.addEventListener('click', () => selectNode(btn)));
    out.querySelectorAll('.v5-copy-cmd').forEach(wireCopyBtn);
    // Auto-select first amber gap (if any) so the user immediately sees actionable context
    const firstGap = out.querySelector('.v5-arch-node.is-gap') || out.querySelector('.v5-arch-node');
    if (firstGap) selectNode(firstGap);
  }

  function renderLifecycleAndHygiene(lifecycle, scan) {
    const chip = document.getElementById('v5-hygiene-chip');
    const lcEl = document.getElementById('v5-lifecycle-summary');
    const docEl = document.getElementById('v5-docs-summary');
    const clEl = document.getElementById('v5-clean-summary');

    const safeCount = scan?.hygiene?.summary?.safeAutoCount ?? 0;
    const missingStamps = scan?.docs?.missingStamp ?? 0;
    const brokenDocs = scan?.docs?.brokenLinkDocs ?? 0;
    if (chip) {
      chip.textContent = safeCount === 0 && missingStamps === 0 && brokenDocs === 0
        ? 'clean'
        : `${missingStamps} doc stamp${missingStamps === 1 ? '' : 's'} · ${safeCount} cleanable`;
    }

    if (lcEl) {
      if (!lifecycle || !lifecycle.ok) {
        lcEl.innerHTML = '<p class="fineprint">Lifecycle store unavailable.</p>';
      } else {
        const hosts = (lifecycle.hostsSeen || []).length ? lifecycle.hostsSeen.join(', ') : 'none yet';
        const latestBlock = lifecycle.latest
          ? `<details class="rnb-expert-details" style="margin-top:8px;">
              <summary class="fineprint" style="cursor:pointer;font-weight:600;">Latest checkpoint details (${esc(lifecycle.latest.host)} · ${esc(lifecycle.latest.ts)})</summary>
              <p class="fineprint" style="margin:6px 0 0;opacity:.9;">${esc(lifecycle.latest.summary || 'checkpoint recorded')}</p>
            </details>`
          : '<p class="fineprint">No cross-host lifecycle checkpoint recorded in this repo yet.</p>';
        lcEl.innerHTML = `
          <div class="v5-hygiene-grid">
            <div class="v5-hy-tile ${lifecycle.dbPresent ? 'is-ok' : ''}">
              <span class="v5-hy-k">AgentDB Store</span>
              <strong>${lifecycle.dbPresent ? '✓ Live & Readable' : 'Ready on first save'}</strong>
              <small>${esc(lifecycle.dbPath)}</small>
            </div>
            <div class="v5-hy-tile is-ok">
              <span class="v5-hy-k">Checkpoints</span>
              <strong>${esc(lifecycle.checkpointCount)} saved</strong>
              <small>Hosts: ${esc(hosts)}</small>
            </div>
          </div>
          ${latestBlock}
        `;
      }
    }

    if (docEl && scan?.docs) {
      const d = scan.docs;
      const okDocs = (d.missingStamp || 0) === 0 && (d.brokenLinkDocs || 0) === 0;
      docEl.innerHTML = `
        <p><b>Markdown Currency & Timestamps:</b>
          <span class="chip ${okDocs ? 'tone-green' : 'tone-amber'}" style="margin-left:6px;">${okDocs ? '✓ All current' : `${esc(d.missingStamp)} need stamps · ${esc(d.brokenLinkDocs)} broken links`}</span>
          <span class="fineprint" style="margin-left:8px;">${esc(d.stamped)} of ${esc(d.scanned)} docs stamped · ${esc(d.staleCodeDocs)} behind linked code</span>
        </p>
      `;
    }

    if (clEl && scan?.hygiene) {
      const h = scan.hygiene;
      const kb = ((h.summary?.reclaimableBytes || 0) / 1024).toFixed(1);
      const safeN = h.summary?.safeAutoCount || 0;
      const preview = (h.safeAuto || []).slice(0, 8).map((item) => `<code>${esc(item.path)}</code>`).join(', ');
      const extra = (h.safeAuto || []).length > 8 ? ` (+${h.safeAuto.length - 8} more)` : '';
      clEl.innerHTML = `
        <p><b>Workspace Hygiene:</b>
          <span class="chip ${safeN === 0 ? 'tone-green' : 'tone-amber'}" style="margin-left:6px;">${safeN === 0 ? '✓ Clean' : `${esc(safeN)} safe temp items (${esc(kb)} KB)`}</span>
          <span class="fineprint" style="margin-left:8px;">${esc(h.summary?.reviewCount || 0)} flagged for review</span>
        </p>
        ${preview ? `<details class="rnb-expert-details" style="margin-top:4px;"><summary class="fineprint" style="cursor:pointer;">View safe cleanup targets (${esc(safeN)})</summary><p class="fineprint" style="margin-top:6px;">${preview}${extra}</p></details>` : ''}
      `;
    }
  }

  async function refreshV5() {
    const promptInput = document.getElementById('v5-intent-input');
    const prompt = promptInput ? promptInput.value.trim() : '';
    const status = document.getElementById('v5-action-status');
    try {
      const [pro, lc, hy] = await Promise.all([
        apiGet(`/api/proactive${prompt ? `?prompt=${encodeURIComponent(prompt)}` : ''}`),
        apiGet('/api/lifecycle'),
        apiGet('/api/hygiene/scan'),
      ]);
      renderProactive(pro);
      renderLifecycleAndHygiene(lc, hy);
    } catch (e) {
      if (status) status.textContent = `Workspace refresh error: ${e.message}`;
    }
  }

  function wireControls() {
    const status = document.getElementById('v5-action-status');
    const setStatus = (msg) => { if (status) status.textContent = msg; };

    const askBtn = document.getElementById('v5-intent-btn');
    if (askBtn) {
      askBtn.addEventListener('click', async () => {
        setStatus('Analyzing codebase + intent…');
        await refreshV5();
        setStatus('Updated proactive recommendations.');
      });
    }

    const cpBtn = document.getElementById('v5-checkpoint-btn');
    if (cpBtn) {
      cpBtn.addEventListener('click', async () => {
        setStatus('Recording cross-host AgentDB lifecycle checkpoint…');
        try {
          const r = await apiPost('/api/lifecycle/checkpoint', {
            host: 'console',
            event: 'console-checkpoint',
            summary: 'Manual lifecycle snapshot saved from RuvNet Brain Console',
          });
          setStatus(`Saved checkpoint (${r.record?.digest || 'ok'}) to ${r.dbFile ? '.swarm/memory.db' : 'lifecycle log'}.`);
          await refreshV5();
        } catch (e) { setStatus(`Checkpoint failed: ${e.message}`); }
      });
    }

    const docBtn = document.getElementById('v5-docs-btn');
    if (docBtn) {
      docBtn.addEventListener('click', async () => {
        setStatus('Previewing Markdown files to stamp…');
        try {
          const dry = await apiPost('/api/hygiene/docs', { apply: false });
          const targets = Array.isArray(dry.wouldStamp) ? dry.wouldStamp : [];
          const total = Number.isFinite(Number(dry.wouldStampCount))
            ? Number(dry.wouldStampCount)
            : targets.length;
          if (!total && !targets.length) {
            setStatus('All scanned Markdown files already have current timestamps.');
            return;
          }
          const scopeDir = dry.cwd || 'current project workspace';
          const verLabel = dry.projectVersion ? `Version ${dry.projectVersion}` : 'project version';
          const sample = targets.slice(0, 10).join('\n  - ');
          const shownCount = Math.min(targets.length, 10);
          const more = total > shownCount ? `\n  ...and ${total - shownCount} more` : '';
          const listBlock = sample ? `\n\nFiles:\n  - ${sample}${more}` : '';
          if (!window.confirm(`Stamp Updated/Created headers (${verLabel}) in ${total} Markdown file(s) under ${scopeDir}?${listBlock}`)) {
            setStatus('Markdown doc sync cancelled.');
            return;
          }
          setStatus('Stamping Markdown Updated/Created headers…');
          const payload = targets.length && total <= targets.length
            ? { apply: true, files: targets }
            : { apply: true };
          const r = await apiPost('/api/hygiene/docs', payload);
          setStatus(`Stamped ${r.stampedNow || 0} Markdown file(s) with Eastern timestamp + Version ${r.projectVersion || ''}.`);
          await refreshV5();
        } catch (e) { setStatus(`Doc sync failed: ${e.message}`); }
      });
    }

    const cleanBtn = document.getElementById('v5-clean-btn');
    if (cleanBtn) {
      cleanBtn.addEventListener('click', async () => {
        setStatus('Previewing safe cleanup targets…');
        try {
          const dry = await apiPost('/api/hygiene/clean', { apply: false });
          const targets = Array.isArray(dry.wouldClean) ? dry.wouldClean : [];
          if (!targets.length) {
            setStatus('Nothing safe to clean — workspace is already tidy.');
            return;
          }
          const sample = targets.slice(0, 10).join('\n  - ');
          const more = targets.length > 10 ? `\n  ...and ${targets.length - 10} more` : '';
          if (!window.confirm(`Clean ${targets.length} safe backup/temp item(s)?\n\n  - ${sample}${more}`)) {
            setStatus('Cleanup cancelled.');
            return;
          }
          setStatus('Cleaning confirmed targets…');
          const r = await apiPost('/api/hygiene/clean', { apply: true, paths: targets });
          setStatus(`Cleaned ${r.cleanedCount || 0} safe item(s) via ${r.method || 'quarantine'}.`);
          await refreshV5();
        } catch (e) { setStatus(`Cleanup failed: ${e.message}`); }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { wireControls(); refreshV5(); });
  } else {
    wireControls();
    refreshV5();
  }
})();
