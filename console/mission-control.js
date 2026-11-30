/* RuvNet Brain Console — Mission Control Upgrades
 *   1. Ask RuvNet Brain (3-tier $0-cost Q&A + ELI15 ON by default + interactive 4-step SVG map)
 *   2. Transparent "Keep Everything Updated" Cockpit
 *   3. "What's New from rUv" Capabilities Radar
 *   4. "Why You Can Trust RuvNet Brain" Interactive Visual Pipeline
 *   5. Lightweight Local + GitHub Feedback Modal
 */
(() => {
  'use strict';

  const GITHUB_ISSUES_URL = 'https://github.com/stuinfla/ruvnet-brain/issues/new';

  function consoleToken() {
    return (typeof window !== 'undefined' && typeof window.__CONSOLE_TOKEN__ === 'string')
      ? window.__CONSOLE_TOKEN__
      : '';
  }

  function cleanNodes(...children) {
    return children.flat().filter((c) => c != null && c !== false && c !== undefined);
  }

  function replaceClean(el, ...children) {
    if (!el) return;
    const valid = cleanNodes(...children).map((c) => (
      (typeof c === 'string' || typeof c === 'number') ? document.createTextNode(String(c)) : c
    ));
    el.replaceChildren(...valid);
  }

  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'class') el.className = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return el;
  }

  async function copyText(text, btn, defaultLabel) {
    const raw = String(text || '');
    if (!raw) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(raw);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = raw;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch {
        ok = false;
      }
    }
    if (btn) {
      const orig = defaultLabel || btn.textContent;
      btn.textContent = ok ? '✓ Copied!' : 'Copy failed — select manually';
      setTimeout(() => { btn.textContent = orig; }, 1800);
    }
  }

  function formatRelativeTime(iso) {
    if (!iso) return 'unknown';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return String(iso);
    const diffSec = Math.round((Date.now() - ts) / 1000);
    if (Math.abs(diffSec) < 60) return 'just now';
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 48) return `${diffHr}h ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatShortDate(iso) {
    if (!iso) return 'verified';
    const raw = String(iso).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const ts = Date.parse(iso);
    return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : String(iso);
  }

  function safeHttpUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    return /^https?:\/\//i.test(u) ? u : null;
  }

  /* A small status lamp. `is-wait` breathes grey while a reading is in flight, then settles into the
     real colour (CSS handles the fade + reduced-motion). */
  function liveDot(state = 'wait', title = '') {
    return h('span', { class: `mc-live-dot is-${state}`, 'aria-hidden': 'true', title: title || null });
  }

  const KNOWLEDGE_MODE_LABEL = { local: 'Local', 'hosted-explicit-only': 'Hosted Explicit', hosted: 'Hosted' };

  /* WHERE THE KNOWLEDGE LIVES — one reading, stated honestly. The Trust drawer used to assert
     "0 GB Hosted MCP" on a machine running in Local mode with the stores on disk. Everything here is
     derived from the live /api/update-inventory payload; with no reading it says so. */
  function describeKnowledgeMode(stores) {
    if (!stores || typeof stores !== 'object') {
      return {
        mode: 'unknown',
        tone: 'tone-wait',
        dot: 'idle',
        chip: 'Knowledge: not read',
        line: 'Could not read where your knowledge lives on this machine — open “Keep Everything Updated” for the diagnostic.',
        sub: 'Local or Hosted — you pick',
      };
    }
    const mode = String(stores.corpusMode || 'local');
    const label = KNOWLEDGE_MODE_LABEL[mode] || mode;
    const n = Number.isFinite(Number(stores.localCount)) ? Number(stores.localCount) : 0;
    const storesTxt = `${n} compiled RVF store${n === 1 ? '' : 's'}`;
    const where = stores.localRoot || '~/.cache/ruvnet-brain/kb';
    const host = String(stores.hostedUrl || 'https://ruvnet-brain.isovision.ai/mcp').replace(/^https?:\/\//, '');
    if (mode === 'hosted') {
      return {
        mode, tone: 'tone-cyan', dot: 'ok',
        chip: `Knowledge: ${label}`,
        line: `Hosted mode — your AI searches the read-only Hosted MCP (${host}).${n > 0 ? ` ${storesTxt} are also installed on this machine (${where}).` : ' No knowledge stores are installed on this machine.'} You install only the CLIs and MCPs you actually use.`,
        sub: n > 0 ? `Hosted · ${n} stores local` : 'Hosted · 0 GB local',
      };
    }
    if (mode === 'hosted-explicit-only') {
      return {
        mode, tone: 'tone-cyan', dot: 'ok',
        chip: `Knowledge: ${label}`,
        line: `Hosted, explicit-only — the Hosted MCP (${host}) is used only when you explicitly run a search; automatic background lookups never call the network.${n > 0 ? ` ${storesTxt} are installed on this machine.` : ''}`,
        sub: 'Hosted · only when asked',
      };
    }
    return {
      mode, tone: n > 0 ? 'tone-green' : 'tone-warn', dot: n > 0 ? 'ok' : 'warn',
      chip: `Knowledge: ${label} · ${n} store${n === 1 ? '' : 's'}`,
      line: n > 0
        ? `Local mode — your AI searches ${storesTxt} on this machine (${where}). The Hosted MCP is not used in this mode, and you install only the CLIs and MCPs you actually use.`
        : `Local mode, but no knowledge stores are installed on this machine yet (${where}) — run the update check in “Keep Everything Updated”.`,
      sub: n > 0 ? `Local · ${n} stores` : 'Local · none installed',
    };
  }

  function applyKnowledgeMode(stores) {
    const d = describeKnowledgeMode(stores);
    const chip = document.getElementById('mc-trust-mode-chip');
    if (chip) {
      chip.className = `chip ${d.tone}`;
      chip.textContent = d.chip;
    }
    const line = document.getElementById('mc-trust-mode-line');
    if (line) {
      line.setAttribute('data-mode', d.mode);
      const dot = line.querySelector('.mc-live-dot');
      if (dot) dot.className = `mc-live-dot is-${d.dot}`;
      const txt = line.querySelector('.mc-mode-text');
      if (txt) txt.textContent = d.line;
    }
    // Pillar 3 of the trust diagram names the mode this machine is actually in.
    const pillar = document.querySelector('#mc-trust-svg-host [data-node-id="trust-hnsw"]');
    const subs = pillar ? pillar.querySelectorAll('.ask-node-sub') : [];
    if (subs.length > 1) subs[1].textContent = d.sub;
    const phoneSub = document.querySelector('#mc-trust-svg-host [data-step-for="trust-hnsw"] .mc-step-sub');
    if (phoneSub && subs.length > 1) phoneSub.textContent = `${subs[0].textContent} · ${d.sub}`;
  }

  function wireSvgTooltips(svgHost, tipBar, getDepth = () => 'eli15', onLockChange = null) {
    if (!svgHost || !tipBar) return;
    const nodes = Array.from(svgHost.querySelectorAll('.brain-svg-node'));
    if (!nodes.length) return;
    let lockedId = null;

    // Phones: the same steps as real HTML cards (CSS swaps them in below 600px, where the drawing's
    // labels would shrink to ~6px). Built from the SVG's own nodes so the two can never disagree.
    const stepCards = new Map();
    const toneOf = (node) => ['green', 'amber', 'red', 'cyan'].find((t) => node.classList.contains(`tone-${t}`)) || 'cyan';
    const stepList = h('ol', { class: 'mc-steps-mobile' }, nodes.map((node, i) => {
      const id = node.getAttribute('data-node-id') || `step-${i + 1}`;
      const card = h('button', {
        type: 'button',
        class: 'mc-step-card',
        'data-tone': toneOf(node),
        'data-step-for': id,
        onclick: (ev) => { ev.stopPropagation(); showTip(node, { lock: true }); },
      },
        h('span', { class: 'mc-step-k mono' }, node.querySelector('.ask-node-step')?.textContent || `STEP ${i + 1}`),
        h('strong', {}, node.querySelector('.ask-node-title')?.textContent || ''),
        h('span', { class: 'mc-step-sub' },
          Array.from(node.querySelectorAll('.ask-node-sub')).map((t) => t.textContent).filter(Boolean).join(' · ')));
      stepCards.set(id, card);
      return h('li', {}, card);
    }));
    svgHost.querySelector('.mc-steps-mobile')?.remove();
    svgHost.append(stepList);

    function showTip(node, { lock = false } = {}) {
      if (!node) return;
      const nodeId = node.getAttribute('data-node-id') || '';
      if (lock) {
        lockedId = lockedId === nodeId ? null : nodeId;
        if (typeof onLockChange === 'function') onLockChange(lockedId);
      }
      for (const n of nodes) {
        const active = n === node || (lockedId && n.getAttribute('data-node-id') === lockedId);
        n.classList.toggle('is-active-node', Boolean(active));
        stepCards.get(n.getAttribute('data-node-id') || '')?.classList.toggle('is-active', Boolean(active));
      }
      const title = node.getAttribute('data-node-title') || '';
      const plain = node.getAttribute('data-node-tip') || '';
      const tech = node.getAttribute('data-node-tech') || '';
      const depth = getDepth();

      const badge = tipBar.querySelector('.mc-tip-badge');
      const txt = tipBar.querySelector('.mc-tip-text');
      if (badge) badge.textContent = title || 'STEP';
      if (txt) {
        replaceClean(
          txt,
          plain,
          (depth === 'technical' && tech)
            ? h('span', { class: 'mc-tip-tech mono' }, `Tech trace: ${tech}`)
            : null,
        );
      }
    }

    for (const node of nodes) {
      node.addEventListener('mouseenter', () => { if (!lockedId) showTip(node); });
      node.addEventListener('focus', () => showTip(node));
      node.addEventListener('click', (ev) => { ev.stopPropagation(); showTip(node, { lock: true }); });
      node.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          showTip(node, { lock: true });
        }
      });
    }

    return {
      selectById(id) {
        const found = nodes.find((n) => n.getAttribute('data-node-id') === id);
        if (found) showTip(found, { lock: true });
      },
    };
  }

  // ── 1. Ask RuvNet Brain (3-Tier $0-Cost Q&A Engine) ───────────────────────────────────────────
  function initAskBrain() {
    const eliToggle = document.getElementById('mc-eli15-toggle');
    const depthPills = Array.from(document.querySelectorAll('[data-mc-depth]'));
    const form = document.getElementById('mc-ask-form');
    const input = document.getElementById('mc-ask-input');
    const submitBtn = document.getElementById('mc-ask-submit');
    const starterChips = Array.from(document.querySelectorAll('[data-ask-starter]'));
    const previewBox = document.getElementById('mc-ask-preview');
    const previewHost = document.getElementById('mc-preview-svg-host');
    const previewTip = document.getElementById('mc-preview-tip');
    const answerBox = document.getElementById('mc-ask-answer');
    const depthHint = document.getElementById('mc-depth-hint');
    if (!form || !input || !answerBox) return () => {};

    const DEPTH_HINT = { eli15: 'Plain English ON', builder: 'Practical steps', technical: 'APIs & sources' };

    let activeDepth = eliToggle?.checked === false ? 'technical' : 'eli15';
    let lastData = null;
    let lockedNodeId = null;
    let inFlight = false;

    wireSvgTooltips(previewHost, previewTip, () => activeDepth);

    const syncDepthUi = () => {
      if (eliToggle) eliToggle.checked = activeDepth === 'eli15';
      for (const pill of depthPills) {
        const on = pill.getAttribute('data-mc-depth') === activeDepth;
        pill.classList.toggle('is-active', on);
        pill.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      if (depthHint) {
        depthHint.textContent = DEPTH_HINT[activeDepth] || DEPTH_HINT.eli15;
        depthHint.setAttribute('data-depth', activeDepth);
      }
      if (lastData) renderAnswer(lastData);
    };
    syncDepthUi();

    if (eliToggle) {
      eliToggle.addEventListener('change', () => {
        activeDepth = eliToggle.checked ? 'eli15' : 'technical';
        syncDepthUi();
      });
    }

    for (const pill of depthPills) {
      pill.addEventListener('click', () => {
        activeDepth = pill.getAttribute('data-mc-depth') || 'eli15';
        syncDepthUi();
      });
    }

    const summaryForDepth = (data) => {
      if (activeDepth === 'technical') return data.technicalSummary || data.builderSummary || data.eli15Summary || '';
      if (activeDepth === 'builder') return data.builderSummary || data.eli15Summary || '';
      return data.eli15Summary || data.builderSummary || '';
    };

    const confidenceMeta = (conf) => {
      if (conf === 'honest-abstain') return { label: 'Honest Abstain (Out of Corpus)', cls: 'tone-warn' };
      if (conf === 'whats-new') return { label: 'Verified rUv Radar', cls: 'tone-green' };
      if (conf === 'gold-bank') return { label: 'Gold Answer Bank', cls: 'tone-green' };
      if (conf === 'concept-guide') return { label: 'Verified Concept Guide', cls: 'tone-green' };
      if (conf === 'routed') return { label: 'Corpus Match', cls: 'tone-cyan' };
      return { label: 'Exact Card Hit', cls: 'tone-green' };
    };

    const SHAPE_LABELS = {
      what_is_it: 'Plain English',
      how_it_works: 'How It Works',
      why_important: 'Why It Matters',
      good_impl: 'Good Implementation',
      good_vs_bad: 'Good vs. Bad',
      when_to_use: 'When to Use',
      where_in_app: 'Where in App',
      how_to_implement: 'Step-by-Step',
    };

    const isTrustedInlineSvg = (raw) =>
      typeof raw === 'string' && /^\s*<svg\b[\s\S]*<\/svg>\s*$/i.test(raw) && !/<script\b/i.test(raw);

    function renderAnswer(data, { fresh = false } = {}) {
      lastData = data;
      if (previewBox) previewBox.hidden = true;
      answerBox.hidden = false;
      if (fresh) {
        // Replay the entrance only for a NEW answer (not when the depth pill re-renders it).
        answerBox.classList.remove('mc-enter');
        void answerBox.offsetWidth;
        answerBox.classList.add('mc-enter');
      }

      if (!data?.ok) {
        answerBox.replaceChildren(
          h('div', { class: 'mc-ans-error', role: 'alert' },
            h('strong', {}, 'Could not run Ask Brain'),
            h('p', {}, data?.error || 'Please type a plain-English question or click one of the starters above.')),
        );
        return;
      }

      const conf = confidenceMeta(data.matchConfidence);
      const readyClis = (data.detectedLocalClis || []).filter((c) => c.readyForTier2);
      const primaryCli = readyClis[0] || null;
      let selectedCliId = data.cliUsed || primaryCli?.id || '';

      const svgContainer = h('div', { class: 'mc-svg-wrap' });
      // diagramSvg is generated locally by our trusted console backend with strict XML escaping.
      svgContainer.innerHTML = data.diagramSvg || '';

      const diagramTip = h('div', { class: 'mc-svg-tooltip-bar', role: 'status', 'aria-live': 'polite' },
        h('span', { class: 'mc-tip-badge mono' }, 'VISUAL MAP'),
        h('span', { class: 'mc-tip-text' }, 'Hover or click any box in the architecture diagram to inspect what happens at that step.'));
      const svgCtrl = wireSvgTooltips(svgContainer, diagramTip, () => activeDepth, (id) => { lockedNodeId = id; });
      if (lockedNodeId) svgCtrl?.selectById(lockedNodeId);

      const cmdBlock = data.starterCommand ? h('div', { class: 'mc-cmd-strip' },
        h('div', { class: 'mc-cmd-code-wrap' },
          h('span', { class: 'mc-cmd-kicker mono' }, 'Quick starter command'),
          h('code', { class: 'mc-cmd-code mono' }, data.starterCommand)),
        h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onclick: (ev) => copyText(data.starterCommand, ev.currentTarget, 'Copy Command'),
        }, 'Copy Command')) : null;

      const tier2Select = readyClis.length > 1
        ? h('select', {
            class: 'mc-cli-select',
            'aria-label': 'Choose local CLI for Tier 2 synthesis',
            onchange: (ev) => {
              selectedCliId = ev.currentTarget.value;
              const chosen = readyClis.find((c) => c.id === selectedCliId);
              if (chosen && tier2Btn) {
                tier2Btn.textContent = `✨ Tailor to My Project (Uses Your Local ${chosen.name} · $0)`;
              }
            },
          },
          readyClis.map((c) => h('option', { value: c.id, selected: c.id === selectedCliId }, `${c.name} ($0 local)`)))
        : null;

      const tier2Btn = h('button', {
        type: 'button',
        class: 'btn btn-apply btn-sm mc-tier2-btn',
        id: 'mc-tier2-btn',
        disabled: !primaryCli || inFlight,
        title: primaryCli
          ? `Optional: send grounded evidence to your already signed-in ${primaryCli.name} CLI ($0 extra API spend)`
          : 'No signed-in local CLI found on PATH; use Copy Grounded Prompt instead',
        onclick: () => {
          if (!primaryCli) return;
          runAsk({ question: data.question, mode: 'local-cli', cli: selectedCliId || primaryCli.id });
        },
      }, primaryCli
        ? `✨ Tailor to My Project (Uses Your Local ${primaryCli.name} · $0)`
        : 'No signed-in local CLI detected · Use Copy Prompt');

      const copyPromptBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        id: 'mc-copy-prompt-btn',
        onclick: (ev) => copyText(data.copyPrompt, ev.currentTarget, '📋 Copy Grounded Prompt (Tier 3)'),
      }, '📋 Copy Grounded Prompt (Tier 3)');

      const tier2Panel = (data.tier2Attempted && data.tier2Ok && data.tailoredAnswer)
        ? h('div', { class: 'mc-tier2-panel', id: 'mc-tier2-output' },
            h('div', { class: 'mc-tier2-head' },
              h('span', { class: 'chip tone-green' }, `Tier 2 · Tailored via ${data.cliName || data.cliUsed} · $0`)),
            h('pre', { class: 'mc-tier2-pre' }, data.tailoredAnswer))
        : (data.tier2Attempted && !data.tier2Ok && data.fallbackReason)
          ? h('div', { class: 'mc-tier2-panel is-fallback', id: 'mc-tier2-output', role: 'status' },
              h('strong', {}, 'Local CLI fallback notice: '),
              data.fallbackReason)
          : null;

      const citationsList = (data.citations || []).length
        ? h('ul', { class: 'mc-cite-list' },
            data.citations.map((c) => h('li', { class: 'mc-cite-item' },
              h('div', { class: 'mc-cite-top' },
                h('span', { class: 'mc-cite-kind mono' }, c.kind || 'source'),
                h('code', { class: 'mc-cite-path mono' }, c.path || c.repo || ''),
                c.path ? h('button', {
                  type: 'button',
                  class: 'mc-copy-mini mono',
                  onclick: (ev) => copyText(c.path, ev.currentTarget, 'Copy path'),
                }, 'Copy path') : null),
              h('p', { class: 'mc-cite-snip' }, c.snippet || c.title || ''))))
        : h('p', { class: 'fineprint' }, 'No corpus passage matched (abstained rather than guessing).');

      const cliMatrix = h('div', { class: 'mc-cli-matrix' },
        (data.detectedLocalClis || []).map((c) => h('span', {
          class: `mc-cli-pill mono ${c.readyForTier2 ? 'is-ready' : 'is-absent'}`,
          title: c.statusNote,
        }, `${c.readyForTier2 ? '●' : '○'} ${c.name}: ${c.readyForTier2 ? '$0 Ready' : c.statusNote}`)));

      const evidenceDrawer = h('details', {
        class: 'mc-evidence-drawer',
        id: 'mc-evidence-drawer',
        open: activeDepth === 'technical' ? true : null,
      },
        h('summary', { class: 'mc-evidence-sum' },
          h('span', {}, activeDepth === 'technical'
            ? 'Grounded Source Citations, CLIs & Portable Prompt'
            : 'Deep Technical & Grounded Evidence'),
          h('span', { class: 'mc-pill-muted mono' },
            `${(data.citations || []).length} citation(s) · ${readyClis.length}/${(data.detectedLocalClis || []).length} local CLIs ready`)),
        h('div', { class: 'mc-evidence-body' },
          activeDepth !== 'technical'
            ? h('div', { class: 'mc-ev-section' },
                h('h4', { class: 'mc-ev-label mono' }, 'Architecture & Crate Trace'),
                h('p', { class: 'mc-ev-tech' }, data.technicalSummary || 'No extra technical trace.'))
            : null,
          h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'Grounded Source Citations'),
            citationsList),
          h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'Detected Local CLIs (Zero Credentials Read or Exposed)'),
            cliMatrix),
          h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'Portable Grounded Prompt (Tier 3 Fallback)'),
            h('pre', { class: 'mc-prompt-pre mono' }, data.copyPrompt || ''))));

      const matchedChips = (data.matchedRepos || []).slice(0, 3).map((r) =>
        h('span', { class: 'chip tone-cyan' }, r));

      const shapeLabel = data.questionShape ? (SHAPE_LABELS[data.questionShape] || data.questionShape) : null;
      const shapePill = shapeLabel
        ? h('span', { class: 'chip tone-amber mc-shape-pill' }, shapeLabel)
        : null;

      let conceptDiagramBox = null;
      if (isTrustedInlineSvg(data.svgDiagram)) {
        const inner = h('div', { class: 'ask-diagram-inner' });
        inner.innerHTML = data.svgDiagram;
        conceptDiagramBox = h('div', { class: 'ask-diagram-box' },
          h('div', { class: 'ask-diagram-head mono' }, 'ARCHITECTURE DIAGRAM'),
          inner);
      }

      const goodList = Array.isArray(data.goodVsBad?.good) ? data.goodVsBad.good : [];
      const badList = Array.isArray(data.goodVsBad?.bad) ? data.goodVsBad.bad : [];
      const goodVsBadBox = (goodList.length || badList.length)
        ? h('div', { class: 'mc-gold-grid mc-gold-goodbad' },
            goodList.length ? h('div', { class: 'mc-gold-card is-good' },
              h('div', { class: 'mc-gold-head mono' }, 'GOOD IMPLEMENTATION'),
              h('ul', { class: 'mc-gold-list' }, goodList.map((item) => h('li', {}, item)))) : null,
            badList.length ? h('div', { class: 'mc-gold-card is-bad' },
              h('div', { class: 'mc-gold-head mono' }, 'AVOID / ANTI-PATTERNS'),
              h('ul', { class: 'mc-gold-list' }, badList.map((item) => h('li', {}, item)))) : null)
        : null;

      const useList = Array.isArray(data.whenToUse) ? data.whenToUse : [];
      const skipList = Array.isArray(data.whenToSkip) ? data.whenToSkip : [];
      const whenBox = (useList.length || skipList.length)
        ? h('div', { class: 'mc-gold-grid mc-gold-when' },
            useList.length ? h('div', { class: 'mc-gold-card is-use' },
              h('div', { class: 'mc-gold-head mono' }, 'WHEN TO USE'),
              h('ul', { class: 'mc-gold-list' }, useList.map((item) => h('li', {}, item)))) : null,
            skipList.length ? h('div', { class: 'mc-gold-card is-skip' },
              h('div', { class: 'mc-gold-head mono' }, 'WHEN TO SKIP'),
              h('ul', { class: 'mc-gold-list' }, skipList.map((item) => h('li', {}, item)))) : null)
        : null;

      replaceClean(
        answerBox,
        h('div', { class: 'mc-ans-top' },
          h('div', { class: 'mc-ans-badges' },
            h('span', { class: `chip ${conf.cls}` }, conf.label),
            shapePill,
            h('span', { class: 'chip tone-green' }, `Tier ${data.tier || 1} · ${data.latencyMs || 1}ms · $0 API`),
            ...matchedChips),
          h('button', {
            type: 'button',
            class: 'mc-reset-btn mono',
            onclick: () => {
              lastData = null;
              lockedNodeId = null;
              answerBox.hidden = true;
              if (previewBox) previewBox.hidden = false;
              input.focus();
            },
          }, 'Clear')),
        h('h3', { class: 'mc-ans-title' }, data.title || 'Answer'),
        h('div', { class: 'mc-ans-summary-card' },
          h('span', { class: 'mc-depth-tag mono' },
            activeDepth === 'eli15' ? 'PLAIN ENGLISH · ELI15' : activeDepth === 'builder' ? 'PRACTICAL BUILDER' : 'DEEP TECHNICAL'),
          h('p', { class: 'mc-ans-summary' }, summaryForDepth(data))),
        conceptDiagramBox,
        goodVsBadBox,
        whenBox,
        svgContainer,
        diagramTip,
        cmdBlock,
        h('div', { class: 'mc-action-bar' },
          tier2Select,
          tier2Btn,
          copyPromptBtn),
        tier2Panel,
        evidenceDrawer,
      );
    }

    async function runAsk({ question, mode = 'instant', cli = null } = {}) {
      const q = String(question ?? input.value ?? '').trim();
      if (!q || inFlight) return;
      if (mode === 'instant') lockedNodeId = null;
      input.value = q;
      inFlight = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = mode === 'local-cli' ? 'Tailoring…' : 'Searching…';
      }
      if (mode === 'local-cli') {
        const t2 = document.getElementById('mc-tier2-btn');
        if (t2) {
          t2.disabled = true;
          t2.textContent = 'Running local CLI (max 20s)…';
        }
      }

      try {
        const res = await fetch('/api/ask-brain', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Console-Token': consoleToken(),
          },
          body: JSON.stringify({
            token: consoleToken(),
            question: q,
            eli15: activeDepth === 'eli15',
            depth: activeDepth,
            mode,
            cli,
          }),
        });
        const data = await res.json().catch(() => ({ ok: false, error: `Server returned HTTP ${res.status}` }));
        renderAnswer(data, { fresh: true });
      } catch (err) {
        renderAnswer({ ok: false, error: err?.message || 'Network error querying /api/ask-brain' }, { fresh: true });
      } finally {
        inFlight = false;
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Ask Brain';
        }
      }
    }

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      runAsk({ question: input.value, mode: 'instant' });
    });

    for (const chip of starterChips) {
      chip.addEventListener('click', () => {
        const q = chip.getAttribute('data-ask-starter') || chip.textContent || '';
        runAsk({ question: q, mode: 'instant' });
      });
    }

    // "/" (or ⌘K / Ctrl+K) jumps to the question box from anywhere — never while typing elsewhere.
    document.addEventListener('keydown', (ev) => {
      if (ev.defaultPrevented) return;
      const isCmdK = (ev.metaKey || ev.ctrlKey) && !ev.altKey && String(ev.key).toLowerCase() === 'k';
      const isSlash = ev.key === '/' && !ev.metaKey && !ev.ctrlKey && !ev.altKey;
      if (!isCmdK && !isSlash) return;
      const t = ev.target;
      const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''));
      if (typing && (isSlash || t !== input)) return;
      const card = document.getElementById('card-ask-brain');
      if (!card || card.classList.contains('deck-hidden')) return;
      ev.preventDefault();
      input.focus();
      input.select?.();
    });

    return (question) => {
      const card = document.getElementById('card-ask-brain');
      if (card?.classList.contains('deck-hidden')) {
        const ovTab = document.querySelector('.deck-tab[data-tab="overview"]');
        if (ovTab) ovTab.click();
        else card.classList.remove('deck-hidden');
      }
      if (card?.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      runAsk({ question, mode: 'instant' });
    };
  }

  // ── 2. Keep Everything Updated Cockpit ────────────────────────────────────────────────────────
  function initUpdateCockpit() {
    const summaryLine = document.getElementById('mc-update-summary');
    const chipsHost = document.getElementById('chips-update-cockpit');
    const body = document.getElementById('body-update-cockpit');
    if (!body) return;

    let checking = false;
    let lastCheckResult = null;
    let activeEditorId = null;

    function render(inv) {
      if (!inv?.ok) {
        if (summaryLine) summaryLine.textContent = 'Unable to load update inventory cleanly.';
        if (chipsHost) chipsHost.replaceChildren(h('span', { class: 'chip tone-warn' }, 'unavailable'));
        body.replaceChildren(h('p', { class: 'fineprint' }, 'Check console server logs for /api/update-inventory.'));
        applyKnowledgeMode(null);
        return;
      }

      const sched = inv.scheduler || {};
      const editors = Array.isArray(inv.editors) ? inv.editors : [];
      const installedEd = editors.filter((e) => e.installed);
      const wiredEd = installedEd.filter((e) => e.wiredToBrain);
      const clis = Array.isArray(inv.clisAndMcps) ? inv.clisAndMcps : [];
      const installedClis = clis.filter((c) => c.installed);
      const stores = inv.knowledgeStores || {};
      applyKnowledgeMode(stores);
      const schedLive = (sched.state === 'active' || sched.state === 'installed') ? 'ok'
        : sched.state === 'degraded' ? 'warn' : 'idle';
      const corpusMode = String(stores.corpusMode || 'local');
      const hostedInUse = corpusMode !== 'local';
      const hostedHost = String(stores.hostedUrl || 'https://ruvnet-brain.isovision.ai/mcp').replace(/^https?:\/\//, '');

      if (summaryLine) {
        summaryLine.textContent = `${sched.scheduleTime || 'Nightly'} (${sched.label || 'com.ruvnet.brain-update'}) · ${wiredEd.length}/${installedEd.length} editors wired · ${installedClis.length} CLIs/MCPs · ${stores.localCount || 0} local RVF stores`;
      }
      if (chipsHost) {
        const schedTone = sched.state === 'active' || sched.state === 'installed' ? 'tone-green'
          : sched.state === 'degraded' ? 'tone-warn' : 'tone-cyan';
        chipsHost.replaceChildren(
          h('span', { class: `chip ${schedTone}` }, `Nightly: ${sched.state || 'checked'}`),
          h('span', { class: 'chip tone-cyan' }, `${wiredEd.length}/${installedEd.length} editors wired`),
          h('span', { class: 'chip tone-green' }, `${stores.localCount || 0} RVF stores`),
        );
      }

      const editorTipBar = h('div', { class: 'mc-svg-tooltip-bar', id: 'mc-editor-tip', role: 'status', 'aria-live': 'polite' },
        h('span', { class: 'mc-tip-badge mono' }, 'EDITOR WIRING'),
        h('span', { class: 'mc-tip-text' }, 'Click or hover any editor badge to inspect its wiring config path & setup command.'));

      const setEditorTip = (ed) => {
        activeEditorId = ed.id;
        for (const tile of editorTiles) {
          tile.classList.toggle('is-selected', tile.getAttribute('data-editor-id') === ed.id);
        }
        const badge = editorTipBar.querySelector('.mc-tip-badge');
        const txt = editorTipBar.querySelector('.mc-tip-text');
        if (badge) badge.textContent = `${ed.name}${ed.version ? ` v${ed.version}` : ''}`;
        if (txt) {
          replaceClean(
            txt,
            `${ed.wiringDetail || ''} · Config: ${ed.configPath || 'N/A'}`,
            !ed.wiredToBrain && (ed.wireCopy || ed.howToWire)
              ? h('span', { class: 'mc-tip-tech mono' },
                  `Wire setup: ${ed.howToWire} `,
                  h('button', {
                    type: 'button',
                    class: 'mc-copy-mini mono',
                    onclick: (ev) => copyText(ed.wireCopy || ed.howToWire, ev.currentTarget, ed.wireCopy?.startsWith('{') ? 'Copy JSON' : 'Copy'),
                  }, ed.wireCopy?.startsWith('{') ? 'Copy JSON' : 'Copy'))
              : null,
          );
        }
      };

      const editorTiles = editors.map((ed) => {
        const cls = ed.wiredToBrain ? 'is-wired' : ed.installed ? 'is-partial' : 'is-missing';
        const statusLabel = ed.wiredToBrain ? 'Wired ✓' : ed.installed ? 'Installed' : 'Not Installed';
        const btn = h('button', {
          type: 'button',
          class: `mc-editor-tile ${cls}${activeEditorId === ed.id ? ' is-selected' : ''}`,
          'data-editor-id': ed.id,
          onmouseenter: () => setEditorTip(ed),
          onfocus: () => setEditorTip(ed),
          onclick: () => setEditorTip(ed),
        },
          h('div', { class: 'mc-editor-top' },
            h('span', { class: 'mc-editor-name' }, ed.name),
            h('span', { class: `mc-status-dot ${cls}` })),
          h('div', { class: 'mc-editor-meta mono' },
            `${statusLabel}${ed.version ? ` · v${ed.version}` : ''}`),
          h('div', { class: 'mc-editor-sub' },
            ed.wiredToBrain
              ? (ed.wiringDetail || 'Connected')
              : ed.installed
                ? `${ed.wiringDetail || 'Installed'} · tap for wire cmd`
                : (ed.wiringDetail || 'Optional')));
        return btn;
      });

      const lastRunStr = sched.lastRun
        ? `${sched.lastRun.status || 'checked'}${sched.lastRun.finishedAt ? ` (${formatRelativeTime(sched.lastRun.finishedAt)})` : ''}${sched.lastRun.detailSummary ? ` · ${sched.lastRun.detailSummary}` : ''}`
        : 'No recorded refresh receipt yet';

      const checkReceiptBox = lastCheckResult
        ? h('div', { class: `mc-check-receipt ${lastCheckResult.ok ? 'is-ok' : 'is-warn'}`, role: 'status' },
            h('strong', {},
              lastCheckResult.blockedReason
                ? `Check skipped cleanly (${lastCheckResult.blockedReason})`
                : lastCheckResult.updateAvailable
                  ? `Update available: v${lastCheckResult.latestVersion} (running v${lastCheckResult.installedVersion})`
                  : lastCheckResult.latestVersion
                    ? `Up to date: v${lastCheckResult.installedVersion} matches ${lastCheckResult.source} v${lastCheckResult.latestVersion}`
                    : `Running v${lastCheckResult.installedVersion || '?'} (${lastCheckResult.error || 'offline / registry unreachable'})`),
            h('span', { class: 'mono mc-check-ts' }, `Checked ${formatRelativeTime(lastCheckResult.checkedAt)} · read-only, 0 files changed`))
        : null;

      const checkBtn = h('button', {
        type: 'button',
        class: 'btn btn-apply btn-sm',
        id: 'mc-run-update-check',
        disabled: checking,
        onclick: async () => {
          checking = true;
          render(inv);
          try {
            const res = await fetch('/api/update-check', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Console-Token': consoleToken(),
              },
              body: JSON.stringify({ token: consoleToken() }),
            });
            lastCheckResult = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
            render(lastCheckResult?.inventory || inv);
          } catch (err) {
            lastCheckResult = { ok: false, error: err?.message || 'Network failure', checkedAt: new Date().toISOString() };
            render(inv);
          } finally {
            checking = false;
            render(lastCheckResult?.inventory || inv);
          }
        },
      }, checking ? 'Checking release…' : '↻ Run Update Check Now');

      const formatVer = (v) => (/^\d/.test(String(v || '')) ? `v${v}` : (v || 'installed'));
      const compactPath = (p) => {
        const raw = String(p || '—');
        if (raw.length <= 54) return raw;
        const tail = raw.split('/').slice(-3).join('/');
        return `…/${tail}`;
      };

      replaceClean(
        body,
        h('div', { class: 'mc-cockpit-grid' },
          h('section', { class: 'mc-cockpit-panel' },
            h('div', { class: 'mc-panel-head' },
              h('h3', {}, liveDot(schedLive, `Scheduler: ${sched.state || 'unknown'}`), 'Nightly Auto-Refresh Scheduler'),
              h('span', { class: `chip ${sched.state === 'active' ? 'tone-green' : 'tone-amber'}` }, sched.state || 'unknown')),
            h('dl', { class: 'mc-kv-list' },
              h('dt', {}, 'Job Label'), h('dd', { class: 'mono' }, sched.label || '—'),
              h('dt', {}, 'Cadence'), h('dd', {}, sched.scheduleTime || '03:30 local daily'),
              h('dt', {}, 'Launch File'), h('dd', { class: 'mono', title: sched.plistOrCronPath || '' }, compactPath(sched.plistOrCronPath)),
              h('dt', {}, 'Last Run'), h('dd', {}, lastRunStr),
              sched.evidence ? [h('dt', {}, 'Diagnostic'), h('dd', { class: 'mc-diag-note' }, sched.evidence)] : null),
            h('div', { class: 'mc-panel-actions' }, checkBtn),
            checkReceiptBox),

          h('section', { class: 'mc-cockpit-panel' },
            h('div', { class: 'mc-panel-head' },
              h('h3', {}, liveDot((stores.localCount || 0) > 0 || hostedInUse ? 'ok' : 'warn', 'Knowledge stores'), 'Knowledge Stores (Local + Hosted)'),
              h('span', { class: 'chip tone-cyan' }, `Mode: ${KNOWLEDGE_MODE_LABEL[corpusMode] || corpusMode}`)),
            h('div', { class: 'mc-store-compare' },
              h('div', { class: 'mc-store-stat' },
                h('span', { class: 'mc-store-num' }, String(stores.localCount || 0)),
                h('span', { class: 'mc-store-lbl' }, 'Local 768d RVF Stores'),
                h('span', { class: 'mc-store-sub mono' }, stores.lastBuiltUtc ? `Built ${stores.lastBuiltUtc.slice(0, 10)}` : compactPath(stores.localRoot || '~/.cache/ruvnet-brain/kb'))),
              h('div', { class: `mc-store-stat${hostedInUse ? '' : ' is-standby'}` },
                h('span', { class: 'mc-store-num is-cyan' }, 'Every 5m'),
                h('span', { class: 'mc-store-lbl' }, hostedInUse ? 'Hosted Read-Only MCP Sync' : 'Hosted MCP · standby'),
                h('span', { class: 'mc-store-sub mono' }, hostedInUse
                  ? `in use · ${hostedHost}`
                  : `not used in Local mode · ${hostedHost}`))))),

        h('section', { class: 'mc-cockpit-panel mc-panel-full' },
          h('div', { class: 'mc-panel-head' },
            h('h3', {}, 'Editors & AI Coding Assistants Detected'),
            h('span', { class: 'mc-pill-muted mono' }, `${wiredEd.length} wired · ${installedEd.length} installed · ${editors.length} checked`)),
          h('div', { class: 'mc-editor-grid' }, ...editorTiles),
          editorTipBar),

        h('section', { class: 'mc-cockpit-panel mc-panel-full' },
          h('div', { class: 'mc-panel-head' },
            h('h3', {}, 'RuvNet CLIs, SDKs & MCP Servers'),
            h('span', { class: 'mc-pill-muted mono' }, `${installedClis.length} active on machine`)),
          h('div', { class: 'mc-cli-pill-grid' },
            clis.map((c) => h('div', {
              class: `mc-inv-cli ${c.installed ? 'is-present' : 'is-absent'}`,
              title: c.location || '',
            },
              h('span', { class: 'mc-inv-cli-name mono' }, c.name),
              h('span', { class: 'mc-inv-cli-ver mono' }, c.installed ? formatVer(c.version) : 'not installed'),
              h('span', { class: 'mc-inv-cli-kind' }, c.kind || ''))))),
      );
    }

    fetch('/api/update-inventory')
      .then((r) => (r.ok ? r.json() : null))
      .then((inv) => render(inv))
      .catch(() => render({ ok: false }));
  }

  // ── 3. New rUv Capabilities Radar ─────────────────────────────────────────────────────────────
  function initWhatsNewRadar(askBrainFn) {
    const summaryLine = document.getElementById('mc-whatsnew-summary');
    const chipsHost = document.getElementById('chips-whats-new');
    const body = document.getElementById('body-whats-new');
    if (!body) return;

    const HIGHLIGHT_COUNT = 6;
    let filter = 'top';
    let payload = null;
    const expandedTech = new Set();

    function render() {
      if (!payload?.ok) {
        if (summaryLine) summaryLine.textContent = 'Unable to load Whats New radar.';
        if (chipsHost) chipsHost.replaceChildren(h('span', { class: 'chip tone-warn' }, 'unavailable'));
        return;
      }
      const newSol = Array.isArray(payload.newSolutions) ? payload.newSolutions : [];
      const gems = Array.isArray(payload.buriedGems) ? payload.buriedGems : [];
      const all = [...newSol, ...gems];
      // Highlights = the most recently dated entries across both lists (stable for undated ones).
      const stamp = (it) => {
        const ts = Date.parse(it?.updatedAt || it?.date || '');
        return Number.isFinite(ts) ? ts : 0;
      };
      const top = all
        .map((it, i) => ({ it, i }))
        .sort((a, b) => (stamp(b.it) - stamp(a.it)) || (a.i - b.i))
        .slice(0, HIGHLIGHT_COUNT)
        .map((x) => x.it);
      const shown = filter === 'new' ? newSol : filter === 'gems' ? gems : filter === 'all' ? all : top;

      if (summaryLine) {
        summaryLine.textContent = `${newSol.length} brand-new solutions + ${gems.length} buried gems inside RuVector & Ruflo (verified ${formatShortDate(payload.updatedAt)})`;
      }
      if (chipsHost) {
        chipsHost.replaceChildren(
          h('span', { class: 'chip tone-green' }, `${newSol.length} new repos`),
          h('span', { class: 'chip tone-cyan' }, `${gems.length} buried gems`),
        );
      }

      const filters = h('div', { class: 'mc-radar-filters' },
        [
          ['top', `Highlights (${top.length})`],
          ['all', `All Verified (${all.length})`],
          ['new', `Brand-New (${newSol.length})`],
          ['gems', `Buried Gems (${gems.length})`],
        ].map(([id, lbl]) => h('button', {
          type: 'button',
          class: `mc-choice-pill${filter === id ? ' is-active' : ''}`,
          'data-radar-filter': id,
          'aria-pressed': filter === id ? 'true' : 'false',
          onclick: () => { filter = id; render(); },
        }, lbl)));

      const cards = shown.map((item) => {
        const isGem = item.category === 'buried-gem';
        const showTech = expandedTech.has(item.id);
        const itemDate = formatShortDate(item.updatedAt || item.date);
        const safeUrl = safeHttpUrl(item.url);
        return h('article', { class: `mc-radar-card ${isGem ? 'is-gem' : 'is-new'}` },
          h('div', { class: 'mc-radar-top' },
            // Only badges that tell cards apart: a gem names its parent repo; "Brand-New" is dropped
            // inside the Brand-New filter (where every card would carry it).
            isGem
              ? h('span', { class: 'chip tone-cyan' }, `Buried Gem · ${item.parentRepo}`)
              : (filter === 'new' ? null : h('span', { class: 'chip tone-green' }, 'Brand-New')),
            item.installedLocally
              ? h('span', { class: 'mc-radar-indexed mono', title: 'This repo is in the knowledge stores installed on this machine' }, '✓ Indexed')
              : null,
            (item.updatedAt || item.date) ? h('span', { class: 'mc-radar-date mono' }, itemDate) : null),
          h('h3', { class: 'mc-radar-title' }, item.name),
          h('p', { class: 'mc-radar-eli15' }, item.eli15),
          item.installOrExplore ? h('code', { class: 'mc-radar-cmd mono' }, item.installOrExplore) : null,
          showTech ? h('div', { class: 'mc-radar-tech-box' },
            h('p', {}, item.technical),
            h('div', { class: 'mc-radar-cite mono' },
              `Source: ${item.citationPath || item.parentRepo}`,
              safeUrl ? [
                document.createTextNode(' · '),
                h('a', { href: safeUrl, target: '_blank', rel: 'noopener noreferrer' }, 'View Repo ↗'),
              ] : null)) : null,
          h('div', { class: 'mc-radar-actions' },
            // Cyan ghost, not amber: asking observes — it changes nothing on the machine.
            h('button', {
              type: 'button',
              class: 'btn btn-ghost btn-sm mc-btn-observe',
              'data-radar-ask': item.id,
              onclick: () => askBrainFn?.(`How do I use ${item.name}?`),
            }, 'Ask Brain How to Use'),
            h('button', {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              onclick: (ev) => copyText(item.installOrExplore, ev.currentTarget, 'Copy Install / Explore'),
            }, 'Copy Install / Explore'),
            h('button', {
              type: 'button',
              class: 'mc-info-link mono',
              onclick: () => {
                if (expandedTech.has(item.id)) expandedTech.delete(item.id);
                else expandedTech.add(item.id);
                render();
              },
            }, showTech ? 'Hide tech trace ▴' : 'ⓘ Tech trace')));
      });

      const more = (filter === 'top' && all.length > top.length)
        ? h('button', {
            type: 'button',
            class: 'mc-info-link mono mc-radar-more',
            onclick: () => { filter = 'all'; render(); },
          }, `Show all ${all.length} verified ▾`)
        : null;
      body.replaceChildren(
        filters,
        h('div', { class: 'mc-radar-grid' }, ...cards),
        ...(more ? [more] : []),
      );
    }

    fetch('/api/whats-new')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { payload = data; render(); })
      .catch(() => { payload = { ok: false }; render(); });
  }

  // ── 4. Why You Can Trust RuvNet Brain SVG Interactive Controller ────────────────────────────────
  function initTrustPipeline() {
    const svgHost = document.getElementById('mc-trust-svg-host');
    const tipBar = document.getElementById('mc-trust-tip');
    if (!svgHost || !tipBar) return;
    wireSvgTooltips(svgHost, tipBar, () => 'technical');
  }

  // ── 4b. Live chrome: the ↻ re-check turns once per press (CSS; off under reduced motion) ───────
  function initLiveChrome() {
    const recheck = document.getElementById('recheck-btn');
    if (!recheck) return;
    recheck.addEventListener('click', () => {
      recheck.classList.remove('is-turning');
      void recheck.offsetWidth;
      recheck.classList.add('is-turning');
    });
    recheck.addEventListener('animationend', () => recheck.classList.remove('is-turning'));
  }

  // ── 5. Console Feedback Modal ─────────────────────────────────────────────────────────────────
  function initFeedbackModal() {
    const modal = document.getElementById('mc-feedback-modal');
    if (!modal) return;
    const openBtns = [
      document.getElementById('mc-feedback-open'),
      document.getElementById('mc-feedback-open-foot'),
    ].filter(Boolean);
    const closeBtn = document.getElementById('mc-feedback-close');
    const msgInput = document.getElementById('mc-feedback-msg');
    const saveBtn = document.getElementById('mc-feedback-save');
    const ghLink = document.getElementById('mc-feedback-gh');
    const statusBox = document.getElementById('mc-feedback-status');
    const catBtns = Array.from(modal.querySelectorAll('[data-fb-cat]'));
    const perBtns = Array.from(modal.querySelectorAll('[data-fb-persona]'));

    let category = 'idea';
    let persona = 'novice';
    let saving = false;

    const buildIssueHref = () => {
      const msg = String(msgInput?.value || '').trim();
      const catNames = { idea: 'Suggestion', bug: 'Bug', question: 'Question', praise: 'Feedback' };
      const title = `[${catNames[category] || 'Feedback'}] ${(msg || 'Console suggestion').slice(0, 72)}`;
      const body = [
        'Submitted from: RuvNet Brain Onboarding Console',
        `Category: ${catNames[category] || category}`,
        `Perspective: ${persona}`,
        '',
        '### Details',
        msg || '(Add your suggestion or observation here)',
      ].join('\n');
      const params = new URLSearchParams({ title, body });
      return `${GITHUB_ISSUES_URL}?${params.toString()}`;
    };

    const syncGhHref = () => {
      if (ghLink) ghLink.setAttribute('href', buildIssueHref());
    };

    const openModal = () => {
      modal.hidden = false;
      syncGhHref();
      if (statusBox) statusBox.hidden = true;
      setTimeout(() => msgInput?.focus(), 20);
    };

    const closeModal = () => {
      modal.hidden = true;
    };

    for (const btn of openBtns) btn.addEventListener('click', openModal);
    closeBtn?.addEventListener('click', closeModal);
    modal.addEventListener('click', (ev) => {
      if (ev.target === modal) closeModal();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !modal.hidden) closeModal();
    });

    for (const b of catBtns) {
      b.addEventListener('click', () => {
        category = b.getAttribute('data-fb-cat') || 'idea';
        for (const x of catBtns) x.classList.toggle('is-active', x === b);
        syncGhHref();
      });
    }
    for (const b of perBtns) {
      b.addEventListener('click', () => {
        persona = b.getAttribute('data-fb-persona') || 'novice';
        for (const x of perBtns) x.classList.toggle('is-active', x === b);
        syncGhHref();
      });
    }
    msgInput?.addEventListener('input', syncGhHref);

    saveBtn?.addEventListener('click', async () => {
      if (saving) return;
      const msg = String(msgInput?.value || '').trim();
      if (msg.length < 3) {
        if (statusBox) {
          statusBox.className = 'mc-feedback-status is-err';
          statusBox.textContent = 'Please type at least a few words before saving.';
          statusBox.hidden = false;
        }
        msgInput?.focus();
        return;
      }
      saving = true;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
      try {
        const res = await fetch('/api/feedback', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Console-Token': consoleToken(),
          },
          body: JSON.stringify({
            token: consoleToken(),
            category,
            persona,
            page: 'console',
            message: msg,
          }),
        });
        const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
        if (!res.ok || !data.ok) {
          if (statusBox) {
            statusBox.className = 'mc-feedback-status is-err';
            statusBox.textContent = data?.error || 'Could not save feedback note.';
            statusBox.hidden = false;
          }
        } else {
          if (statusBox) {
            statusBox.className = 'mc-feedback-status is-ok';
            replaceClean(
              statusBox,
              h('span', {}, `Saved locally (${data.savedPath || 'feedback-submissions.jsonl'}). `),
              data.githubIssueUrl
                ? h('a', { href: data.githubIssueUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Also open pre-filled GitHub Issue ↗')
                : null,
            );
            statusBox.hidden = false;
          }
          if (msgInput) msgInput.value = '';
        }
      } catch (err) {
        if (statusBox) {
          statusBox.className = 'mc-feedback-status is-err';
          statusBox.textContent = err?.message || 'Network failure saving feedback.';
          statusBox.hidden = false;
        }
      } finally {
        saving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Note Locally';
      }
    });
  }

  function mountMissionControl() {
    const askBrainFn = initAskBrain();
    initUpdateCockpit();
    initWhatsNewRadar(askBrainFn);
    initTrustPipeline();
    initLiveChrome();
    initFeedbackModal();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountMissionControl, { once: true });
  } else {
    mountMissionControl();
  }
})();
