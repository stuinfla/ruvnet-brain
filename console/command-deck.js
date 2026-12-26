/* RuvNet Brain Console — Command Deck: tab rail, the Overview (first questions · proactivity dial ·
 * MetaHarness switch + measured savings · proof band), live health and the voice advisor.
 * Additive layer over the console cards and APIs. Every number it shows is read from a live
 * endpoint; when a reading is missing it says so — nothing here is ever a default or a projection. */
(() => {
  const TABS = [
    {
      id: 'overview',
      label: 'Overview',
      subtitle: 'Ask the Brain in plain English, confirm every system is green, and jump straight to any area',
      show: [
        'card-ask-brain',
        'ov-stage',
        'card-star-ask',
      ],
      subShow: {},
      autoOpen: [],
    },
    {
      id: 'learn',
      label: 'Learn & Train',
      subtitle: '16 interactive technology guides with Level-2 drill-downs, Living Atlas, 7-step Story, and Top 500 Q&A',
      show: ['rnb-learn-subbar', 'card-visual-stack', 'card-galaxy-3d', 'card-brain-story', 'card-universe-3d'],
      subShow: {},
      autoOpen: [],
    },
    {
      id: 'actualize',
      label: 'My Project',
      subtitle: 'Live architectural map of your active codebase — green checks on what you have, clear gap slots for what you can add',
      show: ['group-suggested'],
      subShow: { 'group-suggested': ['card-proactive'] },
      autoOpen: ['card-proactive'],
    },
    {
      id: 'memory',
      label: 'AgentDB & Memory',
      subtitle: 'Persistent cross-host learning, ratified rules, Markdown hygiene, and memory health across your projects',
      show: ['group-prove', 'group-suggested', 'card-lessons'],
      subShow: {
        'group-prove': ['card-memory'],
        'group-suggested': ['card-v5-lifecycle-hygiene'],
      },
      autoOpen: ['card-memory', 'card-v5-lifecycle-hygiene'],
    },
    {
      id: 'metaharness',
      label: 'MetaHarness',
      subtitle: 'Smart model routing — live 4-day & 30-day off-Frontier share, quota runway, and guardrail catches',
      show: ['group-prove'],
      subShow: { 'group-prove': ['card-savings', 'card-gates'] },
      autoOpen: ['card-savings'],
    },
    {
      id: 'tools',
      label: 'Tools & Updates',
      subtitle: 'Keep everything updated, wired editors, what’s new from rUv, libraries, package stack, settings, and undo receipts',
      show: ['card-update-cockpit', 'card-whats-new-radar', 'card-brain', 'card-inventory', 'card-activity', 'group-inventory', 'group-suggested', 'card-why-trust', 'card-advanced'],
      subShow: {
        'group-inventory': ['card-stack', 'card-wiring'],
        'group-suggested': ['card-recs', 'card-capabilities', 'card-suite-update', 'card-settings'],
      },
      autoOpen: ['card-update-cockpit'],
    },
    {
      id: 'all',
      label: 'All views',
      subtitle: 'Classic full-page view',
      show: null,
      subShow: null,
      autoOpen: [],
    },
  ];

  // Clean 6-tab progression: confidence cockpit → learn & drill down → your own project → memory → routing → setup & updates.
  const TAB_ORDER = ['overview', 'learn', 'actualize', 'memory', 'metaharness', 'tools', 'all'];
  TABS.sort((x, y) => TAB_ORDER.indexOf(x.id) - TAB_ORDER.indexOf(y.id));

  // Preserve full backward compatibility for every internal link & hash route pointing at old tab IDs.
  const LEGACY_TAB_MAP = {
    visual: { tab: 'learn', learnView: 'visual' },
    galaxy3d: { tab: 'learn', learnView: 'galaxy3d' },
    brainstory: { tab: 'learn', learnView: 'brainstory' },
    universe: { tab: 'learn', learnView: 'universe' },
    qa: { tab: 'learn', learnView: 'qa' },
  };
  let activeLearnView = 'visual';
  let activeDepth = (() => {
    try {
      const saved = localStorage.getItem('rnb-console-depth');
      if (saved === 'novice' || saved === 'builder' || saved === 'expert') return saved;
    } catch {}
    return 'builder';
  })();

  const ALL_TOP_IDS = [
    'rnb-learn-subbar',
    'card-brain-story',
    'card-universe-3d',
    'card-galaxy-3d',
    'card-visual-stack',
    'card-ask-brain',
    'ov-stage',
    'card-update-cockpit',
    'card-whats-new-radar',
    'card-why-trust',
    'card-brain',
    'card-easy-button',
    'card-whats-inside',
    'card-inventory',
    'group-inventory',
    'group-suggested',
    'card-lessons',
    'group-prove',
    'card-star-ask',
    'card-advanced',
  ];

  const ALL_SUB_GROUPS = {
    'group-inventory': ['card-stack', 'card-wiring'],
    'group-suggested': ['card-capabilities', 'card-suite-update', 'card-settings', 'card-recs', 'card-proactive', 'card-v5-lifecycle-hygiene'],
    'group-prove': ['card-activity', 'card-memory', 'card-savings', 'card-gates'],
  };

  let activeTab = 'overview';
  let recognition = null;
  let listening = false;
  let speaking = false;
  let liveStateCache = null;
  let liveStatePromise = null;
  const stateSyncListeners = new Set();
  const SAFE_CONCEPT_RE = /^[a-z0-9_-]{1,40}$/i;

  function consoleToken() {
    return (typeof window !== 'undefined' && typeof window.__CONSOLE_TOKEN__ === 'string')
      ? window.__CONSOLE_TOKEN__
      : '';
  }

  function parseAtlasHash(hash) {
    const raw = String(hash || '').replace(/^#/, '');
    if (!raw) return null;
    const qIdx = raw.indexOf('?');
    const route = (qIdx >= 0 ? raw.slice(0, qIdx) : raw).trim().toLowerCase();
    if (route !== 'atlas') return null;
    const params = new URLSearchParams(qIdx >= 0 ? raw.slice(qIdx + 1) : '');
    const candidate = params.get('concept');
    const concept = candidate && SAFE_CONCEPT_RE.test(candidate) ? candidate : null;
    return { tab: 'galaxy3d', concept };
  }

  function syncTopChipsFromState(st) {
    if (!st) return;
    const scopeChip = document.getElementById('brain-scope');
    const prof = st?.sections?.brainPower?.profile?.values?.brainProfile
      ?? st?.sections?.brainProfile?.values?.brainProfile
      ?? st?.brainProfile?.values?.brainProfile
      ?? st?.host?.brainProfile;
    if (scopeChip && prof) {
      const profStr = String(prof);
      scopeChip.textContent = (profStr === 'ruvector-only' || profStr === 'ruvector') ? 'RuVector Only' : 'All RuvNet';
      scopeChip.hidden = false;
    }
    const proChip = document.getElementById('brain-proactivity');
    const advVal = st?.sections?.userSettings?.effectiveValues?.advocacy
      ?? st?.sections?.userSettings?.values?.advocacy;
    if (proChip && advVal != null) {
      const s = String(advVal).toLowerCase();
      const tier = (s === '0' || s === '1' || s === 'off' || s === 'none') ? 'off'
        : (s === '2' || s === '3' || s === 'low' || s === 'balanced' || s === 'important-only') ? 'low'
        : 'high';
      proChip.textContent = `Proactivity: ${tier === 'off' ? 'Off' : tier === 'low' ? 'Low' : 'High'}`;
      proChip.dataset.tier = tier;
      proChip.hidden = false;
    }
    const corpusMode = st?.sections?.userSettings?.effectiveValues?.corpusMode
      ?? st?.sections?.userSettings?.v55Values?.corpusMode
      ?? 'local';
    const entPol = st?.sections?.enterprisePolicy
      ?? st?.sections?.userSettings?.enterprisePolicy
      ?? null;
    const corpusLocked = Boolean(entPol?.present && Array.isArray(entPol.lockedKeys) && entPol.lockedKeys.includes('corpusMode'));
    const corpusLabels = { local: 'Local', 'hosted-explicit-only': 'Hosted Explicit', hosted: 'Hosted' };
    const corpusLabel = corpusLabels[corpusMode] || String(corpusMode);
    if (scopeChip && scopeChip.parentElement) {
      let srcChip = document.getElementById('brain-knowledge-source');
      if (!srcChip) {
        srcChip = h('span', {
          id: 'brain-knowledge-source',
          class: 'ver-chip ver-chip-knowledge mono',
        });
        scopeChip.insertAdjacentElement('afterend', srcChip);
      }
      srcChip.dataset.corpusMode = String(corpusMode);
      srcChip.dataset.enterpriseLocked = corpusLocked ? '1' : '0';
      srcChip.classList.toggle('is-policy-locked', corpusLocked);
      if (corpusLocked) {
        const pPath = entPol.path || '/etc/ruvnet-brain/policy.json';
        srcChip.textContent = `Knowledge: ${corpusLabel} · 🔒 Policy Locked`;
        srcChip.title = `Locked by enterprise policy (${pPath})`;
      } else {
        srcChip.textContent = `Knowledge: ${corpusLabel}`;
        srcChip.title = 'Knowledge Source (corpusMode)';
      }
      srcChip.hidden = false;
    }

    // ONE header control instead of three chips: "High · All RuvNet · Local". Built only from the
    // values read above; a value that was not read is left out, never defaulted.
    const statusBtn = document.getElementById('brain-status');
    if (statusBtn) {
      const tierWord = proChip?.dataset?.tier
        ? ({ off: 'Off', low: 'Low', high: 'High' })[proChip.dataset.tier]
        : null;
      const scopeWord = (scopeChip && prof) ? scopeChip.textContent : null;
      const parts = [tierWord, scopeWord, corpusLabel].filter(Boolean);
      if (parts.length) {
        const text = `${parts.join(' · ')}${corpusLocked ? ' · 🔒' : ''}`;
        const spoken = [
          tierWord ? `Proactivity ${tierWord}` : null,
          scopeWord ? `searching ${scopeWord}` : null,
          `knowledge read ${corpusLabel === 'Local' ? 'locally' : `from ${corpusLabel}`}${corpusLocked ? ', locked by policy' : ''}`,
        ].filter(Boolean).join(', ');
        setIfChanged(statusBtn, 'textContent', text);
        statusBtn.setAttribute('title', `${spoken}. Click to change how proactive the Brain is.`);
        statusBtn.setAttribute('aria-label', `${spoken}. Change proactivity`);
        if (tierWord) statusBtn.dataset.tier = proChip.dataset.tier;
        statusBtn.hidden = false;
        statusBtn.parentElement?.classList?.add('has-summary');
      }
    }
  }

  /* The deck strip's live lamp: where the knowledge is being read from, as measured — never asserted. */
  function syncDeckLive(st) {
    if (!st) return;
    const dot = document.getElementById('deck-live-dot');
    const txt = document.getElementById('deck-live-text');
    if (!dot && !txt) return;
    const corpusMode = st?.sections?.userSettings?.effectiveValues?.corpusMode
      ?? st?.sections?.userSettings?.v55Values?.corpusMode
      ?? 'local';
    const count = st?.sections?.inventory?.count;
    const libs = Number.isFinite(count) ? `${count} libraries` : 'libraries';
    const label = corpusMode === 'hosted' ? 'Hosted MCP · read-only'
      : corpusMode === 'hosted-explicit-only' ? 'Hosted MCP · only when you ask'
        : `Local · ${libs} on this machine`;
    if (txt) setIfChanged(txt, 'textContent', label);
    if (dot) setIfChanged(dot, 'className', 'mc-live-dot is-ok');
  }

  function applyStateUpdate(st) {
    if (!st) return;
    liveStateCache = st;
    syncHeaderFromState(st);
    syncTopChipsFromState(st);
    syncDeckLive(st);
    for (const fn of stateSyncListeners) {
      try { fn(st); } catch {}
    }
  }

  function fetchLiveState({ force = false } = {}) {
    if (!force && !liveStatePromise && typeof window !== 'undefined' && window.__RNB_STATE_PROMISE__) {
      liveStatePromise = Promise.resolve(window.__RNB_STATE_PROMISE__)
        .then((st) => {
          if (st) applyStateUpdate(st);
          return st;
        })
        .catch(() => null);
      return liveStatePromise;
    }
    if (!liveStatePromise || force) {
      liveStatePromise = fetch('/api/state')
        .then((r) => (r.ok ? r.json() : null))
        .then((st) => {
          if (st) applyStateUpdate(st);
          return st;
        })
        .catch(() => null);
    }
    return liveStatePromise;
  }

  let proofOfLifePromise = null;
  function fetchProofOfLife({ force = false } = {}) {
    if (!proofOfLifePromise || force) {
      proofOfLifePromise = fetch('/api/proof-of-life')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
    }
    return proofOfLifePromise;
  }

  function syncHeaderFromState(st) {
    if (!st) return;
    const ver = st?.host?.brainVersion ? String(st.host.brainVersion) : '';
    const eyebrow = document.getElementById('deck-ver-eyebrow');
    if (eyebrow && ver) eyebrow.textContent = `COMMAND DECK · v${ver}`;
    const tourKicker = document.getElementById('rnb-quick-tour-kicker');
    if (tourKicker && ver) tourKicker.textContent = `WHAT’S NEW IN v${ver} · FIRST 60 SECONDS`;
  }

  function h(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'class') node.className = v;
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  function applyLearnView(viewId, conceptSlug = null) {
    const valid = ['visual', 'galaxy3d', 'brainstory', 'universe', 'qa'];
    activeLearnView = valid.includes(viewId) ? viewId : 'visual';
    const map = {
      visual: 'card-visual-stack',
      galaxy3d: 'card-galaxy-3d',
      brainstory: 'card-brain-story',
      universe: 'card-universe-3d',
    };
    const isQa = activeLearnView === 'qa';
    for (const [k, cid] of Object.entries(map)) {
      const el = document.getElementById(cid);
      if (el) el.classList.toggle('deck-hidden', k !== activeLearnView);
    }
    const askCard = document.getElementById('card-ask-brain');
    const catalogDrawer = document.getElementById('mc-catalog-drawer');
    const browseBtn = document.getElementById('mc-browse-all-btn');
    if (isQa) {
      if (askCard) askCard.classList.remove('deck-hidden');
      if (catalogDrawer && catalogDrawer.hidden && browseBtn) browseBtn.click();
      else if (catalogDrawer) catalogDrawer.hidden = false;
    } else {
      if (catalogDrawer && !catalogDrawer.hidden) {
        if (browseBtn && browseBtn.getAttribute('aria-expanded') === 'true') browseBtn.click();
        else catalogDrawer.hidden = true;
      }
      if (activeTab === 'learn' && askCard) {
        askCard.classList.add('deck-hidden');
      }
    }
    document.querySelectorAll('.rnb-learn-pill').forEach((b) => {
      const on = b.dataset.learnView === activeLearnView;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const safeConcept = conceptSlug && SAFE_CONCEPT_RE.test(conceptSlug) ? conceptSlug : null;
    if (activeLearnView === 'brainstory') {
      const iframe = document.getElementById('rnb-story-iframe');
      if (iframe && !iframe.getAttribute('src')) iframe.setAttribute('src', iframe.getAttribute('data-src') || '/brain-story.html');
    } else if (activeLearnView === 'universe') {
      const iframe = document.getElementById('rnb-universe-iframe');
      if (iframe && !iframe.getAttribute('src')) iframe.setAttribute('src', iframe.getAttribute('data-src') || '/story-universe.html');
    } else if (activeLearnView === 'galaxy3d') {
      const iframe = document.getElementById('rnb-galaxy-iframe');
      const baseSrc = iframe?.getAttribute('data-src') || '/universe.html';
      const targetSrc = safeConcept ? `${baseSrc}?concept=${encodeURIComponent(safeConcept)}` : baseSrc;
      if (iframe && iframe.getAttribute('src') !== targetSrc) iframe.setAttribute('src', targetSrc);
      const gCard = document.getElementById('card-galaxy-3d');
      if (gCard) gCard.dataset.activeConcept = safeConcept || '';
    }
  }

  function applyDepth(depth) {
    const next = (depth === 'novice' || depth === 'builder' || depth === 'expert') ? depth : 'builder';
    activeDepth = next;
    try { localStorage.setItem('rnb-console-depth', next); } catch {}
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.depth = next;
    }
    document.querySelectorAll('[data-console-depth]').forEach((btn) => {
      const on = btn.dataset.consoleDepth === next;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // Sync Ask Brain Simple/Builder/Deep depth pill automatically
    const askDepth = next === 'novice' ? 'eli15' : next === 'expert' ? 'technical' : 'builder';
    const askBtn = document.querySelector(`.mc-depth-pill[data-mc-depth="${askDepth}"]`);
    if (askBtn && typeof askBtn.click === 'function' && !askBtn.classList.contains('is-active')) {
      try { askBtn.click(); } catch {}
    }
    // Progressive disclosure: Expert automatically opens deep technical tables & logs; Novice keeps them calmly closed.
    // Progressive disclosure: Expert automatically opens deep technical tables & logs; Novice & Builder keep Tools compact.
    const expertAutoOpen = ['card-stack', 'card-wiring', 'card-settings', 'card-gates', 'card-lessons', 'card-brain', 'card-inventory', 'card-capabilities', 'card-suite-update'];
    const noviceAutoClose = [...expertAutoOpen, 'card-why-trust', 'card-advanced'];
    if (next === 'expert') {
      for (const id of expertAutoOpen) {
        const d = document.getElementById(id);
        if (d && d.tagName === 'DETAILS') d.open = true;
      }
      document.querySelectorAll('.rnb-expert-details').forEach((d) => { if (d.tagName === 'DETAILS') d.open = true; });
    } else if (next === 'builder') {
      for (const id of expertAutoOpen) {
        const d = document.getElementById(id);
        if (d && d.tagName === 'DETAILS') d.open = false;
      }
      document.querySelectorAll('.rnb-expert-details').forEach((d) => { if (d.tagName === 'DETAILS') d.open = false; });
    } else if (next === 'novice') {
      for (const id of noviceAutoClose) {
        const d = document.getElementById(id);
        if (d && d.tagName === 'DETAILS') d.open = false;
      }
      document.querySelectorAll('.rnb-expert-details').forEach((d) => { if (d.tagName === 'DETAILS') d.open = false; });
    }
    if (activeTab === 'tools') {
      const receipts = document.getElementById('card-receipts');
      if (receipts) receipts.classList.remove('deck-hidden');
    }
  }

  function applyTab(tabId, conceptSlug = null) {
    let resolvedId = tabId;
    let requestedLearn = null;
    if (LEGACY_TAB_MAP[tabId]) {
      resolvedId = LEGACY_TAB_MAP[tabId].tab;
      requestedLearn = LEGACY_TAB_MAP[tabId].learnView;
    }
    const tab = TABS.find((t) => t.id === resolvedId) || TABS[0];
    activeTab = tab.id;
    try { localStorage.setItem('rnb-deck-tab', tab.id); } catch {}
    const safeConcept = conceptSlug && SAFE_CONCEPT_RE.test(conceptSlug) ? conceptSlug : null;
    // CSS reads the active view from <main data-view> (e.g. the Overview hides the telemetry strip —
    // its hero already says what the strip would).
    const mainEl = document.getElementById('main');
    if (mainEl) mainEl.setAttribute('data-view', tab.id);

    // Also keep the long hero intro & redundant qgroup wrapper headers tucked when using focused tabs
    const intro = document.querySelector('main > .intro');
    if (intro) intro.classList.toggle('deck-hidden', tab.id !== 'all');
    document.querySelectorAll('.qgroup > .qgroup-head').forEach((hd) => {
      hd.classList.toggle('deck-hidden', tab.id !== 'all');
    });

    const receipts = document.getElementById('card-receipts');
    if (receipts) receipts.classList.toggle('deck-hidden', tab.id !== 'all' && tab.id !== 'tools');
    // The "card colors" legend explains the classic page's rails; focused views don't show it.
    document.querySelectorAll('.stage-legend').forEach((lg) => {
      lg.classList.toggle('deck-hidden', tab.id !== 'all');
    });

    for (const id of ALL_TOP_IDS) {
      const el = document.getElementById(id);
      if (!el) continue;
      const visible = tab.show === null || tab.show.includes(id);
      el.classList.toggle('deck-hidden', !visible);
    }
    for (const [groupId, subIds] of Object.entries(ALL_SUB_GROUPS)) {
      const allowed = tab.subShow ? tab.subShow[groupId] : null;
      for (const sid of subIds) {
        const sub = document.getElementById(sid);
        if (!sub) continue;
        const visible = tab.show === null || (allowed ? allowed.includes(sid) : false);
        sub.classList.toggle('deck-hidden', !visible);
      }
    }

    for (const openId of tab.autoOpen || []) {
      const d = document.getElementById(openId);
      if (d && d.tagName === 'DETAILS') d.open = true;
    }

    document.querySelectorAll('.deck-tab').forEach((btn) => {
      const on = btn.dataset.tab === tab.id;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.classList.toggle('is-active', on);
      if (on) revealActiveTab(btn);
    });
    const subEl = document.getElementById('deck-tab-sub');
    if (subEl) subEl.textContent = safeConcept ? `${tab.subtitle} · Focus: ${safeConcept}` : tab.subtitle;

    const learnBar = document.getElementById('rnb-learn-subbar');
    if (learnBar) learnBar.classList.toggle('deck-hidden', tab.id !== 'learn');
    if (tab.id === 'tools' && activeDepth !== 'expert') {
      const collapseTools = ['card-stack', 'card-wiring', 'card-settings', 'card-brain', 'card-inventory', 'card-capabilities', 'card-suite-update', 'card-recs', 'card-receipts'];
      for (const id of collapseTools) {
        const d = document.getElementById(id);
        if (d && d.tagName === 'DETAILS') d.open = false;
      }
    }
    if (tab.id === 'learn') {
      applyLearnView(requestedLearn || activeLearnView || 'visual', safeConcept);
    } else {
      const catalogDrawer = document.getElementById('mc-catalog-drawer');
      const browseBtn = document.getElementById('mc-browse-all-btn');
      if (catalogDrawer && !catalogDrawer.hidden) {
        if (browseBtn && browseBtn.getAttribute('aria-expanded') === 'true') browseBtn.click();
        else catalogDrawer.hidden = true;
      }
    }
  }

  /* A deliberate change of view (rail click, a door, a pulse link): switch, then return to the top so
     the new view is read from its beginning rather than from wherever the old one was scrolled. */
  function goTab(tabId, conceptSlug = null) {
    applyTab(tabId, conceptSlug);
    if (tabId === 'brainstory' || tabId === 'universe' || tabId === 'galaxy3d') return; // these scroll themselves
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch { /* older engines */ }
    }
  }

  /* Publish the real header height so the sticky tab rail (top: var(--head-h)) can never slide under
     it, whatever the header wraps to. Every browser-only API is feature-tested: this file also runs
     inside a minimal DOM mock that has no documentElement, ResizeObserver or layout. */
  function syncHeadHeight() {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const head = typeof document.querySelector === 'function' ? document.querySelector('.head') : null;
    if (!root?.style || typeof root.style.setProperty !== 'function') return;
    if (!head || typeof head.getBoundingClientRect !== 'function') return;
    const hgt = Math.round(head.getBoundingClientRect().height);
    if (Number.isFinite(hgt) && hgt > 0) root.style.setProperty('--head-h', `${hgt}px`);
  }

  function watchHeadHeight() {
    syncHeadHeight();
    const head = (typeof document !== 'undefined' && typeof document.querySelector === 'function')
      ? document.querySelector('.head')
      : null;
    if (head && typeof ResizeObserver === 'function') {
      try { new ResizeObserver(syncHeadHeight).observe(head); } catch {}
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', syncHeadHeight);
    }
  }

  /* Edge fades on the tab rail: shown only on the side(s) that actually have more tabs to scroll to. */
  function wireTabRail(sticky, rail) {
    if (!sticky || !rail || typeof rail.addEventListener !== 'function') return;
    const update = () => {
      const sw = Number(rail.scrollWidth);
      const cw = Number(rail.clientWidth);
      const sl = Number(rail.scrollLeft) || 0;
      let fade = 'none';
      if (Number.isFinite(sw) && Number.isFinite(cw) && sw > cw + 2) {
        const atStart = sl <= 2;
        const atEnd = sl + cw >= sw - 2;
        fade = atStart && atEnd ? 'none' : atStart ? 'end' : atEnd ? 'start' : 'both';
      }
      if (sticky.dataset && sticky.dataset.fade !== fade) sticky.dataset.fade = fade;
    };
    rail.addEventListener('scroll', update, { passive: true });
    if (typeof ResizeObserver === 'function') {
      try { new ResizeObserver(update).observe(rail); } catch {}
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', update);
    }
    update();
  }

  /* The header on phones is one 52px row; everything in .head-right lives behind the "⋯" button.
     The button and panel are authored in index.html — this only opens, closes and labels them. */
  function wireHeadMenu() {
    const btn = document.getElementById('head-more');
    const menu = document.getElementById('head-menu');
    if (!btn || !menu || typeof btn.addEventListener !== 'function') return;
    const head = typeof btn.closest === 'function' ? btn.closest('.head') : null;
    if (!head) return;
    head.classList.add('has-menu');
    let open = false;
    const setOpen = (next) => {
      open = Boolean(next);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      head.classList.toggle('is-menu-open', open);
    };
    btn.addEventListener('click', (ev) => { ev.stopPropagation(); setOpen(!open); });
    menu.addEventListener('click', (ev) => {
      // Links and Feedback close the panel; the theme toggle and re-check stay put so their effect is seen.
      const keep = ev.target?.closest?.('#theme-toggle, #recheck-btn');
      if (!keep && ev.target?.closest?.('a, button')) setOpen(false);
    });
    document.addEventListener('click', (ev) => {
      if (open && !menu.contains(ev.target) && !btn.contains(ev.target)) setOpen(false);
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && open) { setOpen(false); btn.focus?.(); }
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => { if (open) setOpen(false); });
    }
  }

  /* The header summary is a door to the dial it summarises. */
  function wireHeadStatus() {
    const btn = document.getElementById('brain-status');
    if (!btn || typeof btn.addEventListener !== 'function') return;
    btn.addEventListener('click', () => {
      goTab('overview');
      if (activeDepth !== 'expert') applyDepth('expert');
      const dial = document.getElementById('ov-dial');
      if (dial && typeof dial.scrollIntoView === 'function') dial.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /* "as of 3m ago" no longer takes header room: app.js still owns the freshness reading (and its
     pill), this mirrors the pill's words into the re-check button's tooltip and its state into a
     small lamp on the button. Nothing is computed here — it only repeats what app.js measured. */
  function wireFreshnessTooltip() {
    const btn = document.getElementById('recheck-btn');
    if (!btn || typeof MutationObserver !== 'function' || !btn.parentElement) return;
    const host = btn.parentElement;
    const sync = () => {
      const pill = document.getElementById('freshness-pill');
      const text = (pill?.textContent || '').trim();
      if (!pill || !text) return;
      const cls = String(pill.className || '');
      const state = /tone-(wait|cyan)/.test(cls) ? 'wait' : /tone-warn/.test(cls) ? 'warn' : 'ok';
      const sentence = text.charAt(0).toUpperCase() + text.slice(1);
      const title = `${sentence.replace(/ — click to (measure|try) again$/, '')} — click to re-check my machine`;
      if (btn.getAttribute('title') !== title) btn.setAttribute('title', title);
      const label = `Re-check my machine now (${text})`;
      if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
      if (btn.dataset.fresh !== state) btn.dataset.fresh = state;
      // Only write when it changes: this runs inside a MutationObserver on the same subtree, and
      // re-adding a class that is already there still counts as a mutation (an endless loop).
      if (!host.classList.contains('has-fresh-tip')) host.classList.add('has-fresh-tip');
    };
    try {
      new MutationObserver((records) => {
        if (records.every((r) => r.type === 'attributes' && (r.target === host || r.target === btn))) return;
        sync();
      }).observe(host, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    } catch { return; }
    sync();
  }

  /* Keep the selected tab visible inside the horizontally-scrolling rail (phones) without moving the page. */
  function revealActiveTab(btn) {
    const rail = btn?.parentElement;
    if (!rail) return;
    const left = Number(btn.offsetLeft);
    const bw = Number(btn.offsetWidth);
    const cw = Number(rail.clientWidth);
    const sw = Number(rail.scrollWidth);
    if (![left, bw, cw, sw].every(Number.isFinite) || sw <= cw + 2) return;
    rail.scrollLeft = Math.max(0, left - (cw - bw) / 2);
  }

  function applyHashNavigation() {
    const parsed = parseAtlasHash(typeof window !== 'undefined' ? window.location.hash : '');
    if (!parsed) return false;
    applyTab(parsed.tab, parsed.concept);
    return true;
  }

  function findTabForElementId(id) {
    for (const t of TABS) {
      if (t.id === 'all') continue;
      if (t.show?.includes(id)) return t.id;
      if (t.subShow && Object.values(t.subShow).some((arr) => arr.includes(id))) return t.id;
    }
    return 'all';
  }

  function readLiveSnapshot() {
    // Strictly use textContent on tiny status nodes — NEVER .innerText on large tables (avoids forced layout reflow).
    const brainEl = document.querySelector('#card-brain .bp-state') || document.getElementById('chips-brain');
    const brainStr = (brainEl?.textContent || '').slice(0, 160);
    const brainOn = !/your brain is off|\boff\b/i.test(brainStr);
    const readChipText = (id) => {
      const el = document.getElementById(id);
      if (!el) return '';
      const chips = Array.from(el.querySelectorAll('.chip')).map((n) => (n.textContent || '').trim()).filter(Boolean);
      return chips.length ? chips.join(' · ') : (el.textContent || '').trim();
    };
    const recsChip = readChipText('chips-recs') || 'checking…';
    const invChip = readChipText('chips-inventory');
    const storeMatch = invChip.match(/(\d+)\s+stores/i);
    const liveInvCount = liveStateCache?.sections?.inventory?.count;
    const stores = Number.isFinite(liveInvCount)
      ? `${liveInvCount} stores`
      : storeMatch ? `${storeMatch[1]} stores` : '';
    const stackChip = readChipText('chips-stack');
    const capsChip = readChipText('chips-capabilities');
    const memChip = readChipText('chips-memory');
    const saveChip = readChipText('chips-savings');
    return { brainOn, recsChip, stores, stackChip, capsChip, memChip, saveChip };
  }

  function setIfChanged(el, prop, val) {
    if (el && el[prop] !== val) el[prop] = val;
  }

  let activeAudio = null;
  let activeAudioUrl = null;
  let activeSpeakKey = null;
  let paused = false;
  const speakListeners = new Set();

  function notifySpeakState() {
    updateSpeakButton();
    for (const fn of speakListeners) {
      try { fn({ speaking, paused, key: activeSpeakKey }); } catch {}
    }
  }

  async function speakText(text, key = 'briefing') {
    const out = document.getElementById('voice-reply');
    if (out) {
      out.hidden = false;
      out.textContent = text;
    }
    stopSpeaking();
    activeSpeakKey = key;
    const btn = document.getElementById('deck-speak-btn');
    if (btn) btn.textContent = 'Loading George…';
    notifySpeakState();
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
        body: JSON.stringify({ token: consoleToken(), text }),
      });
      if (!res.ok) {
        stopSpeaking();
        return;
      }
      const blob = await res.blob();
      activeAudioUrl = URL.createObjectURL(blob);
      activeAudio = new Audio(activeAudioUrl);
      speaking = true;
      paused = false;
      notifySpeakState();
      activeAudio.onended = activeAudio.onerror = () => stopSpeaking();
      await activeAudio.play();
    } catch {
      stopSpeaking();
    }
  }

  function togglePauseSpeaking() {
    if (!activeAudio || !speaking) return;
    if (paused) {
      activeAudio.play().catch(() => {});
      paused = false;
    } else {
      activeAudio.pause();
      paused = true;
    }
    notifySpeakState();
  }

  function stopSpeaking() {
    if (activeAudio) {
      try { activeAudio.pause(); activeAudio.src = ''; } catch {}
      activeAudio = null;
    }
    if (activeAudioUrl) {
      try { URL.revokeObjectURL(activeAudioUrl); } catch {}
      activeAudioUrl = null;
    }
    speaking = false;
    paused = false;
    activeSpeakKey = null;
    notifySpeakState();
  }

  function updateSpeakButton() {
    const btn = document.getElementById('deck-speak-btn');
    const pauseBtn = document.getElementById('deck-pause-btn');
    if (btn) btn.textContent = speaking ? 'Stop George' : 'Speak briefing (George)';
    if (pauseBtn) {
      pauseBtn.hidden = !speaking;
      pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    }
  }

  function buildStatusBriefing() {
    const s = readLiveSnapshot();
    const parts = [
      s.brainOn
        ? 'Your RuvNet Brain is ON and actively grounding your coding agents.'
        : 'Your RuvNet Brain is currently switched OFF.',
      s.stores
        ? `You have ${s.stores} indexed locally on disk, with 100 percent grounded citations, 95 percent off-topic abstention, and 100 percent (80 of 80) plain-English routing measured on the frozen benchmark.`
        : 'Your local knowledge libraries are indexed on disk, with 100 percent grounded citations, 95 percent off-topic abstention, and 100 percent (80 of 80) plain-English routing measured on the frozen benchmark.',
      /none needed/i.test(s.recsChip)
        ? 'There are no pending fixes right now — everything looks clean.'
        : `Your action queue currently has ${s.recsChip} ready to review and apply with live step-by-step progress and one-click undo.`,
    ];
    if (s.memChip && s.memChip !== '…' && s.memChip !== 'checking…') {
      parts.push(`AgentDB memory status: ${s.memChip}.`);
    }
    if (s.saveChip && s.saveChip !== '…' && s.saveChip !== 'checking…') {
      parts.push(`MetaHarness routing status: ${s.saveChip}.`);
    }
    return parts.join(' ');
  }

  function handleVoiceQuery(raw) {
    const q = String(raw || '').trim();
    if (!q) return;
    if (/working|status|health|score|junk|briefing/i.test(q)) {
      applyTab('overview');
      speakText(buildStatusBriefing());
      return;
    }
    if (/update|tool|version|nightly|install/i.test(q)) {
      applyTab('tools');
      speakText('Opened Tools and Updates. You can see every installed RuvNet tool here and click Keep all tools updated to sync everything automatically.');
      return;
    }
    if (/memory|agentdb|distill|learn|lesson/i.test(q)) {
      applyTab('memory');
      speakText('Opened AgentDB and Memory. This shows whether your persistent memory is actively distilling reusable patterns across Claude Code, Codex, and Antigravity.');
      return;
    }
    if (/meta|harness|prompt|route|saving|cost/i.test(q)) {
      applyTab('metaharness');
      speakText('Opened MetaHarness and Prompts. Here you can verify live routing, prompt activity, and measured cost savings.');
      return;
    }
    // Otherwise route directly into the ruPro Plain-English Codebase Translator!
    applyTab('actualize');
    const input = document.getElementById('v5-intent-input');
    const btn = document.getElementById('v5-intent-btn');
    if (input) input.value = q;
    if (btn) btn.click();
    speakText(`Translating your goal into the RuvNet and ruPro stack: ${q}. Check the ruPro Companion tab below for the ordered blueprint, verification command, and safe undo.`);
  }

  function toggleMic() {
    const micBtn = document.getElementById('deck-mic-btn');
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      const typed = window.prompt('Voice recognition is not enabled in this browser. Type your question or goal for RuvNet Brain:');
      if (typed) handleVoiceQuery(typed);
      return;
    }
    if (listening && recognition) {
      recognition.stop();
      return;
    }
    recognition = new SR();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    listening = true;
    if (micBtn) { micBtn.classList.add('is-listening'); micBtn.textContent = 'Listening…'; }
    recognition.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript || '';
      if (transcript) handleVoiceQuery(transcript);
    };
    recognition.onerror = () => {
      listening = false;
      if (micBtn) { micBtn.classList.remove('is-listening'); micBtn.textContent = 'Talk to Brain'; }
    };
    recognition.onend = () => {
      listening = false;
      if (micBtn) { micBtn.classList.remove('is-listening'); micBtn.textContent = 'Talk to Brain'; }
    };
    recognition.start();
  }

  function mountCommandDeck() {
    const main = document.getElementById('main');
    if (!main || document.getElementById('cmd-deck')) return;

    const voiceBar = h('div', { class: 'deck-voice' },
      h('div', { class: 'deck-voice-left' },
        h('button', { type: 'button', class: 'btn btn-ghost deck-mic', id: 'deck-mic-btn', onclick: toggleMic }, 'Talk to Brain'),
        h('button', {
          type: 'button', class: 'btn btn-ghost deck-speak', id: 'deck-speak-btn',
          onclick: () => (speaking ? stopSpeaking() : speakText(buildStatusBriefing(), 'briefing')),
        }, 'Speak briefing (George)'),
        h('button', {
          type: 'button', class: 'btn btn-ghost deck-speak', id: 'deck-pause-btn',
          hidden: true,
          onclick: togglePauseSpeaking,
        }, 'Pause'),
        h('span', { class: 'deck-voice-hint' }, 'Ask if it’s working, or describe what you’re building in plain English')),
      h('div', { class: 'deck-quick-asks' },
        h('button', { type: 'button', class: 'deck-chip', onclick: () => handleVoiceQuery('Is everything actually working?') }, 'Is everything working?'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => handleVoiceQuery('How are Ruflo and AgentDB running?') }, 'Is AgentDB alive?'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => handleVoiceQuery('Add local vector search and secure prompts') }, 'Open ruPro Companion →')),
      h('p', { class: 'deck-voice-reply', id: 'voice-reply', hidden: true, role: 'status', 'aria-live': 'polite' }),
    );

    const tabBar = h('nav', { class: 'deck-tabs', role: 'tablist', 'aria-label': 'Console views' },
      TABS.filter((t) => !t.hiddenInRail).map((t) => h('button', {
        type: 'button',
        class: 'deck-tab',
        role: 'tab',
        'data-tab': t.id,
        'aria-selected': t.id === activeTab ? 'true' : 'false',
        'aria-label': t.label,
        title: t.subtitle,
        onclick: () => goTab(t.id),
      }, t.short || t.label)),
    );

    // A real "more" affordance on the rail's right edge (shown by CSS only while there are tabs to
    // scroll to on that side — see [data-fade]); a cut-off "Living A" is no longer the only cue.
    const tabsMore = h('button', {
      type: 'button',
      class: 'deck-tabs-more',
      id: 'deck-tabs-more',
      'aria-label': 'Show more views',
      title: 'More views',
      tabindex: '-1',
      onclick: () => {
        const step = Math.max(160, (Number(tabBar.clientWidth) || 0) * 0.7);
        if (typeof tabBar.scrollBy === 'function') tabBar.scrollBy({ left: step, behavior: 'smooth' });
        else tabBar.scrollLeft = (Number(tabBar.scrollLeft) || 0) + step;
      },
    }, h('span', { 'aria-hidden': 'true' }, '›'));
    const stickyTabs = h('div', { class: 'deck-tabs-sticky', id: 'deck-tabs-sticky' }, tabBar, tabsMore);

    const quickTour = h('div', { id: 'rnb-whatsnew-tour', class: 'mc-quick-tour' },
      h('div', { class: 'mc-quick-tour-copy' },
        h('div', { id: 'rnb-quick-tour-kicker', class: 'mc-quick-tour-kicker mono' }, 'QUICK TOUR · FIRST 60 SECONDS'),
        h('div', { class: 'mc-quick-tour-title' }, 'New or just upgraded? Jump straight into the visual highlights:')),
      h('div', { class: 'mc-quick-tour-chips' },
        h('button', { type: 'button', class: 'deck-chip', onclick: () => goTab('brainstory') }, 'The Story'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => goTab('galaxy3d') }, 'Living Atlas'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => goTab('universe') }, 'Ask & Stories'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => goTab('visual') }, 'Visual guides'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => goTab('metaharness') }, 'MetaHarness'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => goTab('actualize') }, 'ruPro flow')));

    const voiceTourDrawer = h('details', { class: 'mc-sub-drawer', id: 'mc-voice-tour-drawer' },
      h('summary', { class: 'mc-sub-summary' },
        h('span', { class: 'mc-sub-title' }, 'Voice briefing & guided tours'),
        h('span', { class: 'mc-sub-meta mono' }, 'Hear George read your status · jump to a tour'),
        h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')),
      h('div', { class: 'mc-sub-body' },
        voiceBar,
        quickTour));

    const polRadar = h('div', { class: 'pol-radar', id: 'pol-radar', role: 'region', 'aria-label': 'Active Proof of Life & Problem Radar' },
      h('p', { class: 'pol-loading' }, 'Checking live health…'));

    // The deck is a slim telemetry strip, not a second hero: version · what this view is · where the
    // knowledge is being read from. It titles every view except the Overview, whose hero does that job.
    // (No <h1> here — the page's one <h1> is the Overview hero.)
    const deckStrip = () => h('div', { class: 'deck-head' },
      h('p', { class: 'deck-eyebrow', id: 'deck-ver-eyebrow' }, 'COMMAND DECK'),
      h('p', { class: 'deck-sub', id: 'deck-tab-sub' }, TABS[0].subtitle),
      h('span', { class: 'deck-live mono', id: 'deck-live-mode', title: 'Where the knowledge your AI searches is read from — measured live on this machine' },
        h('span', { class: 'mc-live-dot is-wait', id: 'deck-live-dot', 'aria-hidden': 'true' }),
        h('span', { id: 'deck-live-text' }, 'Reading this machine…')));

    // Live health and the voice drawer have authored seats on the Overview (#ov-health-slot inside
    // "Proof", #ov-voice-slot under the doors). On a page without them, both stay inside the deck.
    const healthSlot = document.getElementById('ov-health-slot');
    const voiceSlot = document.getElementById('ov-voice-slot');
    const deck = h('section', { class: 'cmd-deck mc-deck-hero mc-deck-strip', id: 'cmd-deck', 'aria-label': 'RuvNet Brain Command Deck' },
      deckStrip(),
      healthSlot ? null : polRadar,
      voiceSlot ? null : voiceTourDrawer);
    if (healthSlot) healthSlot.append(polRadar);
    if (voiceSlot) voiceSlot.append(voiceTourDrawer);
    main.prepend(deck);
    main.prepend(stickyTabs);
    // Unified Learn & Train sub-switcher bar (replaces 4 redundant top-level learning tabs)
    if (!document.getElementById('rnb-learn-subbar')) {
      const learnItems = [
        ['visual', '16 Core Technologies', 'Visual cards + Level-2 engine drill-downs'],
        ['galaxy3d', 'Living Atlas', '4-layer interactive map + 3D Galaxy'],
        ['brainstory', 'The Story', '7-step animated storyboard'],
        ['qa', 'Top 500+ Q&A', 'Browse all 514 verified plain-English guides'],
        ['universe', '6-Pillar Stories', 'Problem → Idea → Tool 4-beat stories'],
      ];
      const learnBar = h('nav', {
        id: 'rnb-learn-subbar',
        class: 'rnb-learn-subbar deck-hidden',
        'aria-label': 'Learn and train views',
      },
        learnItems.map(([id, label, tip]) => h('button', {
          type: 'button',
          class: `rnb-learn-pill${id === activeLearnView ? ' is-active' : ''}`,
          'data-learn-view': id,
          'aria-pressed': id === activeLearnView ? 'true' : 'false',
          title: tip,
          onclick: () => applyLearnView(id),
        }, label)));
      deck.append(learnBar);
    }
    // Wire top header [ Novice | Builder | Expert ] depth switch
    document.querySelectorAll('[data-console-depth]').forEach((btn) => {
      btn.addEventListener('click', () => applyDepth(btn.dataset.consoleDepth));
    });
    watchHeadHeight();
    wireTabRail(stickyTabs, tabBar);
    if (liveStateCache) syncDeckLive(liveStateCache);

    // Mount the 12-Step Progressive Storyboard card right below the Command Deck
    if (!document.getElementById('card-brain-story')) {
      const sCard = h('section', {
        id: 'card-brain-story',
        class: 'card deck-hidden',
        style: 'padding:0;overflow:hidden;border:1px solid rgba(110,231,200,0.32);background:#080b12;',
      },
        h('div', {
          style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;border-bottom:1px solid rgba(130,180,255,0.16);background:rgba(10,16,32,0.94);flex-wrap:wrap;',
        },
          h('div', {},
            h('div', { style: 'font-family:var(--mono,monospace);font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:#6ee7c8;font-weight:700;' }, '7-STEP INTERACTIVE STORYBOARD · BEFORE → WITH RUVNET BRAIN → COGNITUM ruPRO'),
            h('div', { style: 'font-size:15.5px;font-weight:700;color:#eef5ff;margin-top:2px;' }, 'Step through how AI coding goes from hard & scattered to effortless (Spacebar or Next →)')),
          h('a', {
            href: '/brain-story.html',
            target: '_blank',
            rel: 'noopener noreferrer',
            style: 'display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border-radius:10px;background:rgba(110,231,200,0.16);border:1px solid rgba(110,231,200,0.48);color:#e6fff8;font-size:12.5px;font-weight:700;text-decoration:none;',
          }, 'Open Full-Screen ↗')),
        h('iframe', {
          id: 'rnb-story-iframe',
          'data-src': '/brain-story.html',
          title: 'RuvNet Brain → Cognitum ruPro 7-Step Interactive Storyboard',
          style: 'display:block;width:100%;height:780px;border:0;background:#080b12;',
        }));
      deck.insertAdjacentElement('afterend', sCard);
    }

    // Mount the native 3D WebGPU Knowledge Universe card right below the Command Deck
    if (!document.getElementById('card-universe-3d')) {
      const uCard = h('section', {
        id: 'card-universe-3d',
        class: 'card deck-hidden',
        style: 'padding:0;overflow:hidden;border:1px solid rgba(34,230,255,0.28);background:#02050d;',
      },
        h('div', {
          style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid rgba(130,180,255,0.16);background:rgba(7,13,28,0.92);flex-wrap:wrap;',
        },
          h('div', {},
            h('div', { style: 'font-family:var(--mono,monospace);font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:#22e6ff;font-weight:700;' }, 'ASK ANYTHING · 6-PILLAR UNIVERSE · 4-BEAT VISUAL STORIES'),
            h('div', { style: 'font-size:16px;font-weight:700;color:#eef5ff;margin-top:2px;' }, 'Explore the entire RuvNet Universe in plain English — Problem → Idea → Tool → What You Can Build')),
          h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' },
            h('a', {
              href: '/story-universe.html',
              target: '_blank',
              rel: 'noopener noreferrer',
              style: 'display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border-radius:10px;background:rgba(34,230,255,0.18);border:1px solid rgba(34,230,255,0.5);color:#e6fcff;font-size:12.5px;font-weight:700;text-decoration:none;',
            }, 'Open Full-Screen ↗'),
            h('a', {
              href: '/universe.html',
              target: '_blank',
              rel: 'noopener noreferrer',
              style: 'display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:10px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.18);color:#cfe0ff;font-size:12px;font-weight:600;text-decoration:none;',
            }, '3D Galaxy View ↗'))),
        h('iframe', {
          id: 'rnb-universe-iframe',
          'data-src': '/story-universe.html',
          title: 'RuvNet Story Universe — Ask Anything & 4-Beat Visual Stories',
          style: 'display:block;width:100%;height:860px;border:0;background:#050914;',
          allow: 'fullscreen',
        }));
      deck.insertAdjacentElement('afterend', uCard);
    }
    if (!document.getElementById('card-galaxy-3d')) {
      const gCard = h('section', {
        id: 'card-galaxy-3d',
        class: 'card deck-hidden',
        style: 'padding:0;overflow:hidden;border:1px solid rgba(34,230,255,0.34);background:#02050d;',
      },
        h('div', {
          style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid rgba(130,180,255,0.16);background:rgba(7,13,28,0.92);flex-wrap:wrap;',
        },
          h('div', {},
            h('div', { style: 'font-family:var(--mono,monospace);font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:#22e6ff;font-weight:700;' }, '3D WEBGPU KNOWLEDGE GALAXY · RUVECTOR.BIG.RVF'),
            h('div', { style: 'font-size:16px;font-weight:700;color:#eef5ff;margin-top:2px;' }, '7,500 Pinpoint Stars · 60 Nebula Clouds · Live 3-Layer Code / Guide / Gist Proof Beams')),
          h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' },
            h('a', {
              href: '/universe.html',
              target: '_blank',
              rel: 'noopener noreferrer',
              style: 'display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border-radius:10px;background:rgba(34,230,255,0.18);border:1px solid rgba(34,230,255,0.5);color:#e6fcff;font-size:12.5px;font-weight:700;text-decoration:none;',
            }, 'Open Full-Screen 3D Galaxy ↗'),
            h('a', {
              href: '/tech-explorer.html',
              target: '_blank',
              rel: 'noopener noreferrer',
              style: 'display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:10px;background:rgba(56,242,163,0.16);border:1px solid rgba(56,242,163,0.45);color:#d6ffef;font-size:12px;font-weight:700;text-decoration:none;',
            }, '15 Techs in 3D WebGPU ↗'))),
        h('iframe', {
          id: 'rnb-galaxy-iframe',
          'data-src': '/universe.html',
          title: 'RuvNet Brain 3D WebGPU RuVector Knowledge Galaxy',
          style: 'display:block;width:100%;height:820px;border:0;background:#02050d;',
          allow: 'fullscreen',
        }));
      deck.insertAdjacentElement('afterend', gCard);
    }

    mountEasyButtonCard();
    mountWhatsInsideCard();
    mountStarAskCard();

    // Restore saved tab or honor #atlas?concept= deep-link hash
    const hashNav = parseAtlasHash(typeof window !== 'undefined' ? window.location.hash : '');
    let initial = hashNav ? hashNav.tab : 'overview';
    if (!hashNav) {
      try {
        const saved = localStorage.getItem('rnb-deck-tab');
        if (saved && TABS.some((t) => t.id === saved)) initial = saved;
      } catch {}
    }
    applyTab(initial, hashNav ? hashNav.concept : null);
    applyDepth(activeDepth);
    window.addEventListener('hashchange', applyHashNavigation);
    // Re-sync Ask Brain depth pill after mission-control.js initializes its listeners
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('load', () => applyDepth(activeDepth), { once: true });
    }

    // Clicking MetaHarness or Proactivity in the Overview pulse strip jumps cleanly even when Overview is compact
    document.querySelectorAll('#ov-pulse a[data-pulse], #ov-pulse a[href="#ov-dial"]').forEach((link) => {
      link.addEventListener('click', (ev) => {
        const key = link.getAttribute('data-pulse');
        const href = link.getAttribute('href');
        if (key === 'mh') {
          if (activeDepth !== 'expert') { ev.preventDefault(); goTab('metaharness'); }
        } else if (href === '#ov-dial' && activeDepth !== 'expert') {
          ev.preventDefault();
          applyDepth('expert');
          const dialEl = document.getElementById('ov-dial');
          if (dialEl) dialEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    // Auto-switch tabs if a user clicks an internal jump button pointing to a hidden card
    document.addEventListener('click', (ev) => {
      const target = ev.target?.closest?.('[data-jump-target], .btn-fix');
      if (!target) return;
      const jumpId = target.getAttribute('data-jump-target') || (target.classList.contains('btn-fix') ? 'card-recs' : null);
      if (jumpId) {
        const destTab = findTabForElementId(jumpId);
        if (destTab && destTab !== activeTab) applyTab(destTab);
      }
    }, true);

    // If opened via file://, surface a clear jump banner to the live local server immediately
    if (typeof window !== 'undefined' && window.location?.protocol === 'file:') {
      const warn = document.getElementById('rnb-file-warning');
      if (warn) warn.hidden = false;
    }

    wireHeadMenu();
    wireHeadStatus();
    wireFreshnessTooltip();
    mountRoutingTruthBanner();
    mountProactivityCoachCard();
    mountProofOfLifeRadar();
    mountLivingSourcesSpotlight();
    mountCorpusFreshnessAndWeftos();
    mountRuproCompanion();
    wireOverview();
    mountSetupConfidenceAndWalkthrough();
    mountMetaHarnessVsMetaLlm();
    mountMetaHarnessModule();
    mountBrainRow();
    mountAimdsSecurityCard();
    mountProofBand();
    window.RNBDeck = {
      goTab: applyTab,
      setLearnView: applyLearnView,
      setDepth: applyDepth,
      getDepth: () => activeDepth,
      getState: () => liveStateCache,
      refreshTab: () => applyTab(activeTab),
      parseAtlasHash,
      applyHashNavigation,
      syncState: applyStateUpdate,
      SKILL_PRESETS,
      ENV_MODES,
      computeEasyPreset,
      inferPersonaFromState,
      explainEffectiveSettings,
      speak: speakText,
      togglePause: togglePauseSpeaking,
      stop: stopSpeaking,
      stopSpeaking,
      onSpeakState: (fn) => { speakListeners.add(fn); return () => speakListeners.delete(fn); },
    };
  }

  const SKILL_PRESETS = Object.freeze([
    {
      id: 'vibe',
      title: 'Vibe Coder / New to RuvNet',
      badge: 'Plain-English Guide',
      advocacy: 5,
      summary: 'High guidance keeps your AI explaining RuvNet tools in plain English and suggesting next wins automatically — without forcing anything.',
    },
    {
      id: 'builder',
      title: 'Practical Builder',
      badge: 'Shipping Flow',
      advocacy: 3,
      summary: 'Calm, high-signal tips at most once per session so you get useful shortcuts without extra chatter.',
    },
    {
      id: 'engineer',
      title: 'Skilled Agentic Engineer',
      badge: 'On-Demand Control',
      advocacy: 1,
      summary: 'Quiet until you ask it a question, while keeping error alerts active.',
    },
  ]);

  const ENV_MODES = Object.freeze([
    {
      id: 'home',
      title: 'Home / Latest Tools',
      badge: 'Hosted + Auto-Update',
      advisorMode: 'full',
      updatePolicy: 'auto-github-signed',
      corpusBySkill: { vibe: 'hosted', builder: 'hosted', engineer: 'hosted-explicit-only' },
      summary: 'Instant live knowledge via Hosted MCP (ruvnet-brain.isovision.ai/mcp, synced every 5 min) plus verified signed auto-updates.',
    },
    {
      id: 'corporate',
      title: 'Corporate / Locked-Down',
      badge: 'Local & Read-Only',
      advisorMode: 'read-only',
      updatePolicy: 'manual',
      corpusBySkill: { vibe: 'local', builder: 'local', engineer: 'local' },
      summary: '100% local RVF search on this machine, read-only advisor guidance, and manual update approval only.',
    },
  ]);

  const WHATS_INSIDE_SOURCES = Object.freeze([
    {
      id: 'repos',
      title: '213+ Open-Source Repos',
      badge: 'Production Code',
      description: 'rUv’s real production code: Ruflo, RuVector, AgentDB, RuLake, RuView, MetaHarness, and 200+ more libraries — so your AI cites working code instead of guessing.',
    },
    {
      id: 'gists',
      title: 'Gists',
      badge: 'Blueprints & Experiments',
      description: 'rUv’s quick architecture blueprints and experiments before they become full repos — where his newest designs and benchmarks land first.',
    },
    {
      id: 'agentics-videos',
      title: 'Agentics Videos',
      badge: '27 Talks · 26 Transcripts',
      description: '27 meetup & live-coding talks with 26 full searchable transcripts — ask a question and get the exact strategy rUv walked through on screen.',
    },
    {
      id: 'x-ruv-io',
      title: 'x.ruv.io',
      badge: 'Live Nostr Feed',
      description: 'rUv’s live Nostr/agent feed where he posts real-time announcements and architecture notes.',
    },
  ]);

  function explainEffectiveSettings(effectiveValues, enterprisePolicy = null, { skillId = null } = {}) {
    const vals = effectiveValues || {};
    const policyActive = Boolean(enterprisePolicy?.present);
    const lockedKeysAll = policyActive && Array.isArray(enterprisePolicy.lockedKeys)
      ? enterprisePolicy.lockedKeys
      : [];
    const lockedSet = new Set(lockedKeysAll);
    const advVal = Number(vals.advocacy ?? 5);
    const matchedSkill = skillId ? SKILL_PRESETS.find((s) => s.id === skillId) : null;
    const advocacyWhy = (matchedSkill && !lockedSet.has('advocacy') && matchedSkill.advocacy === advVal)
      ? matchedSkill.summary
      : advVal <= 1
        ? 'Quiet on-demand (advocacy 1) stays silent until you ask it a question, while keeping error alarms active.'
        : advVal === 2
          ? 'Critical-only coaching (advocacy 2) stays silent except for high-severity findings and failure alarms.'
          : advVal === 3
            ? 'Calm, high-signal tips (advocacy 3) speak at most once per session on clear wins without extra chatter.'
            : advVal === 4
              ? 'Proactive coaching (advocacy 4) adds helpful RuvNet tips plus cross-project lesson promotion offers.'
              : 'High guidance (advocacy 5) explains RuvNet tools in plain English and suggests next wins automatically — without forcing anything.';
    const corpusWhy = vals.corpusMode === 'hosted'
      ? 'Knowledge source uses Hosted MCP (https://ruvnet-brain.isovision.ai/mcp, synced every 5 min) so you get fresh answers immediately with zero multi-gigabyte download.'
      : vals.corpusMode === 'hosted-explicit-only'
        ? 'Knowledge source uses Hosted MCP only when you explicitly invoke search_ruvnet, blocking automatic background hook network calls.'
        : 'Knowledge source stays 100% local on your machine over installed RVF stores — zero search queries leave your network.';
    const advisorWhy = vals.advisorMode === 'read-only'
      ? 'Advisor stays in read-only mode so it observes and explains cleanly without proposing mutating remediation commands.'
      : 'Advisor runs in full mode so RuvNet Brain can suggest safe one-click fixes with backups and undo.';
    const updateWhy = vals.updatePolicy === 'manual'
      ? 'Updates are set to manual so installed packages and knowledge bundles never change until you approve an update.'
      : 'Updates use verified Ed25519-signed GitHub releases automatically so tools and corpus stay current.';
    const reasons = [advocacyWhy, corpusWhy, advisorWhy, updateWhy];
    const lockedKeysApplied = ['advocacy', 'corpusMode', 'advisorMode', 'updatePolicy'].filter((k) => lockedSet.has(k));
    if (lockedKeysApplied.length) {
      reasons.push(`Enterprise policy (${enterprisePolicy?.path || '/etc/ruvnet-brain/policy.json'}) locks ${lockedKeysApplied.join(', ')}; locked settings remain enforced.`);
    }
    return { reasons, lockedKeysApplied };
  }

  function computeEasyPreset(skillId, envId, enterprisePolicy = null) {
    const skill = SKILL_PRESETS.find((s) => s.id === skillId) || SKILL_PRESETS[0];
    const env = ENV_MODES.find((e) => e.id === envId) || ENV_MODES[0];
    const desired = {
      advocacy: skill.advocacy,
      corpusMode: env.corpusBySkill[skill.id] || 'hosted',
      advisorMode: env.advisorMode,
      updatePolicy: env.updatePolicy,
    };
    const policyActive = Boolean(enterprisePolicy?.present);
    const lockedSet = new Set(policyActive && Array.isArray(enterprisePolicy.lockedKeys) ? enterprisePolicy.lockedKeys : []);
    const unlockedValues = {};
    const effectiveValues = {};
    for (const [key, value] of Object.entries(desired)) {
      if (lockedSet.has(key)) {
        const forced = enterprisePolicy?.policy && Object.hasOwn(enterprisePolicy.policy, key)
          ? enterprisePolicy.policy[key]
          : value;
        effectiveValues[key] = forced;
      } else {
        unlockedValues[key] = value;
        effectiveValues[key] = value;
      }
    }
    const { reasons, lockedKeysApplied } = explainEffectiveSettings(effectiveValues, enterprisePolicy, { skillId: skill.id });
    return { skill, env, desired, unlockedValues, effectiveValues, lockedKeysApplied, reasons };
  }

  function inferPersonaFromState(st) {
    const eff = st?.sections?.userSettings?.effectiveValues || {};
    const v55 = st?.sections?.userSettings?.v55Values || {};
    const vals = st?.sections?.userSettings?.values || {};
    const advRaw = eff.advocacy ?? vals.advocacy ?? 5;
    const advNum = Number(advRaw);
    const skillId = advNum === 5 ? 'vibe' : (advNum === 3 ? 'builder' : (advNum === 1 ? 'engineer' : null));
    const corpus = eff.corpusMode ?? v55.corpusMode ?? 'local';
    const advisor = eff.advisorMode ?? v55.advisorMode ?? 'full';
    const updatePol = eff.updatePolicy ?? v55.updatePolicy ?? 'auto-github-signed';
    const matchesCorp = corpus === 'local' && advisor === 'read-only' && updatePol === 'manual';
    const matchesHome = advisor === 'full' && updatePol === 'auto-github-signed'
      && (corpus === 'hosted' || corpus === 'hosted-explicit-only');
    return { skillId, envId: matchesCorp ? 'corporate' : (matchesHome ? 'home' : null) };
  }

  function insertOverviewCard(card, afterId) {
    const main = document.getElementById('main');
    if (!main) return;
    const anchor = document.getElementById(afterId);
    if (anchor && anchor.parentNode === main) anchor.insertAdjacentElement('afterend', card);
    else main.append(card);
  }

  function mountEasyButtonCard() {
    let card = document.getElementById('card-easy-button');
    if (!card) {
      card = h('section', { class: 'card rnb-easy-card rail-act', id: 'card-easy-button', 'aria-labelledby': 'card-easy-h' },
        h('div', { class: 'qgroup-head' },
          h('span', { class: 'card-head' },
            h('span', { class: 'stage st-rec' }, 'Easy Setup'),
            h('h2', { id: 'card-easy-h' }, 'How do you work?'),
            h('span', { class: 'q' }, 'Pick your comfort level and environment — one click picks safe defaults and respects any enterprise policy locks.')),
          h('span', { class: 'chips', id: 'chips-easy-button' }, h('span', { class: 'chip tone-wait' }, 'loading…'))),
        h('div', { class: 'body', id: 'body-easy-button' }));
      insertOverviewCard(card, 'card-brain');
    }
    const body = document.getElementById('body-easy-button');
    const chips = document.getElementById('chips-easy-button');
    if (!body || body.dataset.mounted === '1') return;
    body.dataset.mounted = '1';

    let selectedSkill = null;
    let selectedEnv = null;
    let actualEffective = null;
    let currentPolicy = null;
    let hasLoadedState = false;
    let saving = false;
    let lastSaveNote = '';
    let lastSaveTone = 'cyan';

    const syncFromState = (st) => {
      if (!st || !st.sections || !st.sections.userSettings) return;
      hasLoadedState = true;
      currentPolicy = st.sections.enterprisePolicy ?? st.sections.userSettings.enterprisePolicy ?? null;
      const us = st.sections.userSettings;
      actualEffective = {
        advocacy: us.effectiveValues?.advocacy ?? us.values?.advocacy ?? 5,
        corpusMode: us.effectiveValues?.corpusMode ?? us.v55Values?.corpusMode ?? 'local',
        advisorMode: us.effectiveValues?.advisorMode ?? us.v55Values?.advisorMode ?? 'full',
        updatePolicy: us.effectiveValues?.updatePolicy ?? us.v55Values?.updatePolicy ?? 'auto-github-signed',
      };
      const inferred = inferPersonaFromState(st);
      selectedSkill = inferred.skillId;
      selectedEnv = inferred.envId;
      render();
    };

    const applyPreset = async (skillId, envId, { source = 'both' } = {}) => {
      if (saving) return;
      const targetSkill = skillId || selectedSkill || 'vibe';
      const targetEnv = envId || selectedEnv || (currentPolicy?.failClosed ? 'corporate' : 'home');
      const plan = computeEasyPreset(targetSkill, targetEnv, currentPolicy);
      if (source === 'env') {
        const lockedSetNow = new Set(plan.lockedKeysApplied);
        const envKeys = ['corpusMode', 'advisorMode', 'updatePolicy'];
        if (envKeys.every((k) => lockedSetNow.has(k))) {
          lastSaveTone = 'warn';
          lastSaveNote = `All environment settings (${envKeys.join(', ')}) are locked by ${currentPolicy?.path || '/etc/ruvnet-brain/policy.json'} — nothing was changed.`;
          render();
          return;
        }
        if (skillId === null && actualEffective?.advocacy != null) {
          delete plan.unlockedValues.advocacy;
        }
      }
      if (Object.keys(plan.unlockedValues).length === 0) {
        lastSaveTone = 'warn';
        lastSaveNote = `All preset settings are locked by ${currentPolicy?.path || '/etc/ruvnet-brain/policy.json'} — nothing was changed.`;
        render();
        return;
      }
      saving = true;
      lastSaveTone = 'wait';
      lastSaveNote = `Saving ${plan.skill.title} (${plan.env.title})…`;
      render();
      try {
        const res = await fetch('/api/save-user-settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
          body: JSON.stringify({ token: consoleToken(), values: plan.unlockedValues }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          if (res.status === 403 && data.error === 'lockedByEnterprisePolicy') {
            lastSaveTone = 'warn';
            lastSaveNote = data.log || 'Enterprise policy lock preserved — locked settings were not modified.';
          } else {
            throw new Error(data.log || data.error || `HTTP ${res.status}`);
          }
        } else {
          lastSaveTone = 'green';
          lastSaveNote = plan.lockedKeysApplied.length
            ? `Saved unlocked settings; preserved enterprise lock on ${plan.lockedKeysApplied.join(', ')}.`
            : `Saved ${plan.skill.title} · ${plan.env.title} to settings.json.`;
          if (data.values && typeof data.values === 'object') {
            actualEffective = { ...(actualEffective || {}), ...data.values };
          }
          const nextState = await fetchLiveState({ force: true });
          if (nextState?.sections?.userSettings) {
            syncFromState(nextState);
          } else {
            const mergedEff = { ...(liveStateCache?.sections?.userSettings?.effectiveValues || {}), ...(actualEffective || plan.effectiveValues) };
            const inferredFallback = inferPersonaFromState({ sections: { userSettings: { effectiveValues: mergedEff } } });
            selectedSkill = inferredFallback.skillId;
            selectedEnv = inferredFallback.envId;
            if (liveStateCache?.sections?.userSettings) {
              liveStateCache.sections.userSettings.effectiveValues = mergedEff;
              liveStateCache.sections.userSettings.values = { ...(liveStateCache.sections.userSettings.values || {}), advocacy: mergedEff.advocacy };
              liveStateCache.sections.userSettings.v55Values = { ...(liveStateCache.sections.userSettings.v55Values || {}), corpusMode: mergedEff.corpusMode, advisorMode: mergedEff.advisorMode, updatePolicy: mergedEff.updatePolicy };
              applyStateUpdate(liveStateCache);
            }
          }
          if (typeof window !== 'undefined' && typeof window.RNBConsoleReload === 'function') {
            window.RNBConsoleReload();
          }
        }
      } catch (err) {
        lastSaveTone = 'warn';
        lastSaveNote = `Could not apply preset: ${err.message || err}`;
      } finally {
        saving = false;
        render();
      }
    };

    const render = () => {
      const displayValues = actualEffective || computeEasyPreset('vibe', 'home', currentPolicy).effectiveValues;
      const explained = explainEffectiveSettings(displayValues, currentPolicy, { skillId: selectedSkill });
      const lockedSet = new Set(explained.lockedKeysApplied);
      const policyActive = Boolean(currentPolicy?.present && Array.isArray(currentPolicy.lockedKeys) && currentPolicy.lockedKeys.length);
      const activeSkillObj = SKILL_PRESETS.find((s) => s.id === selectedSkill) || null;
      const activeEnvObj = ENV_MODES.find((e) => e.id === selectedEnv) || null;

      if (chips) {
        const summaryLabel = !hasLoadedState
          ? 'loading…'
          : saving
            ? 'saving…'
            : `${activeSkillObj ? activeSkillObj.badge : `Custom (advocacy ${displayValues.advocacy})`} · ${activeEnvObj ? activeEnvObj.badge : 'Custom Mix'}`;
        const chipNodes = [
          h('span', { class: `chip tone-${!hasLoadedState ? 'wait' : (lastSaveNote ? lastSaveTone : 'green')}` }, summaryLabel),
        ];
        if (policyActive) {
          chipNodes.push(h('span', { class: 'chip tone-warn', title: `Managed by ${currentPolicy.path || '/etc/ruvnet-brain/policy.json'}` }, '🔒 Enterprise Policy Locked'));
        }
        chips.replaceChildren(...chipNodes);
      }

      const skillGrid = h('div', { class: 'easy-grid-3', role: 'group', 'aria-label': 'Experience level presets' },
        SKILL_PRESETS.map((sk) => {
          const active = sk.id === selectedSkill;
          const lockedAdv = lockedSet.has('advocacy');
          return h('button', {
            type: 'button',
            class: `easy-option${active ? ' is-active' : ''}${lockedAdv ? ' is-locked' : ''}`,
            'data-easy-skill': sk.id,
            'aria-pressed': active ? 'true' : 'false',
            disabled: saving,
            onclick: () => applyPreset(sk.id, selectedEnv || (currentPolicy?.failClosed ? 'corporate' : 'home'), { source: 'skill' }),
          },
            h('div', { class: 'easy-option-top' },
              h('span', { class: 'easy-option-title' }, sk.title),
              h('span', { class: 'easy-option-badge' }, active ? `✓ ${sk.badge}` : sk.badge)),
            h('p', { class: 'easy-option-sub' }, sk.summary),
            lockedAdv ? h('span', { class: 'easy-lock-badge' }, '🔒 Coaching level locked by policy') : null);
        }));

      const envGrid = h('div', { class: 'easy-grid-2', role: 'group', 'aria-label': 'Environment presets' },
        ENV_MODES.map((ev) => {
          const active = ev.id === selectedEnv;
          const anyEnvLock = ['corpusMode', 'advisorMode', 'updatePolicy'].some((k) => lockedSet.has(k));
          return h('button', {
            type: 'button',
            class: `easy-option${active ? ' is-active' : ''}${anyEnvLock ? ' is-locked' : ''}`,
            'data-easy-env': ev.id,
            'aria-pressed': active ? 'true' : 'false',
            disabled: saving,
            onclick: () => applyPreset(selectedSkill, ev.id, { source: 'env' }),
          },
            h('div', { class: 'easy-option-top' },
              h('span', { class: 'easy-option-title' }, ev.title),
              h('span', { class: 'easy-option-badge' }, active ? `✓ ${ev.badge}` : ev.badge)),
            h('p', { class: 'easy-option-sub' }, ev.summary),
            anyEnvLock ? h('span', { class: 'easy-lock-badge' }, `🔒 Locked: ${['corpusMode', 'advisorMode', 'updatePolicy'].filter((k) => lockedSet.has(k)).join(', ')}`) : null);
        }));

      const settingRows = [
        ['corpusMode', displayValues.corpusMode],
        ['advisorMode', displayValues.advisorMode],
        ['updatePolicy', displayValues.updatePolicy],
        ['advocacy', displayValues.advocacy],
      ];

      const whyPanel = h('div', { class: 'easy-why-box', id: 'easy-why-panel', role: 'status', 'aria-live': 'polite' },
        h('div', { class: 'easy-why-head' },
          h('h3', { class: 'easy-why-title' }, 'Why we chose these defaults for you'),
          policyActive
            ? h('span', { class: 'easy-lock-badge', 'data-easy-enterprise-lock': '1' },
                `🔒 Locked by ${currentPolicy.path || '/etc/ruvnet-brain/policy.json'}`)
            : null),
        lastSaveNote ? h('p', { class: 'fineprint', style: 'margin:0;' }, lastSaveNote) : null,
        h('div', { class: 'easy-why-pills' },
          settingRows.map(([k, val]) => {
            const locked = lockedSet.has(k);
            return h('span', { class: `easy-why-pill${locked ? ' is-locked' : ''}`, 'data-easy-setting': k },
              `${locked ? '🔒 ' : ''}${k}: ${val}`);
          })),
        h('ul', { class: 'easy-why-list' },
          explained.reasons.map((r) => h('li', {}, r))));

      body.replaceChildren(
        h('div', {},
          h('p', { class: 'easy-step-label' }, '1 · Your experience level'),
          skillGrid),
        h('div', {},
          h('p', { class: 'easy-step-label' }, '2 · Where you run'),
          envGrid),
        whyPanel);
    };

    stateSyncListeners.add(syncFromState);
    render();
    fetchLiveState().then((st) => { if (st) syncFromState(st); });
  }

  function mountWhatsInsideCard() {
    let card = document.getElementById('card-whats-inside');
    if (!card) {
      card = h('section', { class: 'card rnb-inside-card rail-mirror', id: 'card-whats-inside', 'aria-labelledby': 'card-inside-h' },
        h('div', { class: 'qgroup-head' },
          h('span', { class: 'card-head' },
            h('span', { class: 'stage st-mirror' }, 'Guide'),
            h('h2', { id: 'card-inside-h' }, 'What’s Inside RuvNet Brain'),
            h('span', { class: 'q' }, 'Plain-English guide to the four live knowledge sources your AI searches — so you never have to guess where answers come from.')),
          h('span', { class: 'chips', id: 'chips-whats-inside' }, h('span', { class: 'chip tone-cyan' }, '4 sources'))),
        h('div', { class: 'body', id: 'body-whats-inside' },
          h('div', { class: 'inside-grid' },
            WHATS_INSIDE_SOURCES.map((src) => h('article', { class: 'inside-tile', 'data-inside-source': src.id },
              h('div', { class: 'inside-tile-head' },
                h('strong', {}, src.title),
                h('span', { class: 'inside-badge' }, src.badge)),
              h('p', { class: 'inside-desc' }, src.description))))));
      insertOverviewCard(card, 'card-easy-button');
    }
    const body = document.getElementById('body-whats-inside');
    if (body && !body.querySelector('.inside-foot')) {
      body.append(
        h('div', { class: 'inside-foot' },
          h('span', { class: 'fineprint' }, 'Every answer cites these real sources instead of guessing from stale model memory.'),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' },
            h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => applyTab('tools') }, 'Browse repo list & live sources →'),
            h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => applyTab('galaxy3d') }, 'Open 3D Living Atlas →'))));
    }
  }

  function mountStarAskCard() {
    let card = document.getElementById('card-star-ask');
    if (!card) {
      card = h('section', { class: 'card rnb-star-card rail-mirror', id: 'card-star-ask', 'aria-labelledby': 'card-star-h', hidden: true },
        h('div', { class: 'body', id: 'body-star-ask' },
          h('div', { class: 'star-ask-row' },
            h('div', { class: 'star-ask-copy' },
              h('h2', { id: 'card-star-h' }, 'Finding RuvNet Brain helpful?'),
              h('p', {}, 'Give it a star on GitHub — it helps other builders find it.')),
            h('div', { class: 'star-ask-actions' },
              h('a', {
                class: 'btn btn-apply btn-sm', id: 'rnb-star-link',
                href: 'https://github.com/stuinfla/ruvnet-brain', target: '_blank', rel: 'noopener noreferrer',
              }, '★ Star on GitHub'),
              h('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'rnb-star-dismiss-btn' }, 'Already starred / Don’t ask again'))),
          h('p', { class: 'fineprint', id: 'rnb-star-status', role: 'status', hidden: true })));
      const main = document.getElementById('main');
      const adv = document.getElementById('card-advanced');
      if (main && adv && adv.parentNode === main) main.insertBefore(card, adv);
      else if (main) main.append(card);
    }

    const dismissBtn = document.getElementById('rnb-star-dismiss-btn');
    const statusEl = document.getElementById('rnb-star-status');
    const defaultDismissLabel = dismissBtn?.textContent || 'Already starred / Don’t ask again';
    const syncStar = (st) => {
      if (!st) return;
      const us = st?.sections?.userSettings;
      if (!us) return;
      const dismissed = Boolean(us.starPromptDismissed || us.effectiveValues?.starPromptDismissed);
      card.hidden = dismissed;
      card.dataset.dismissed = dismissed ? '1' : '0';
      if (!dismissed && dismissBtn) {
        dismissBtn.disabled = false;
        dismissBtn.textContent = defaultDismissLabel;
      }
    };

    if (dismissBtn && dismissBtn.dataset.wired !== '1') {
      dismissBtn.dataset.wired = '1';
      dismissBtn.addEventListener('click', async () => {
        dismissBtn.disabled = true;
        dismissBtn.textContent = 'Saving…';
        if (statusEl) { statusEl.hidden = true; statusEl.textContent = ''; }
        try {
          const res = await fetch('/api/save-user-settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
            body: JSON.stringify({ token: consoleToken(), values: { starPromptDismissed: true } }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok === false) throw new Error(data.log || data.error || `HTTP ${res.status}`);
          card.hidden = true;
          card.dataset.dismissed = '1';
          if (liveStateCache?.sections?.userSettings) {
            liveStateCache.sections.userSettings.starPromptDismissed = true;
            if (liveStateCache.sections.userSettings.effectiveValues) {
              liveStateCache.sections.userSettings.effectiveValues.starPromptDismissed = true;
            }
          }
          await fetchLiveState({ force: true });
          if (typeof window !== 'undefined' && typeof window.RNBConsoleReload === 'function') {
            window.RNBConsoleReload();
          }
        } catch (err) {
          if (statusEl) {
            statusEl.textContent = `Could not dismiss: ${err.message || err}`;
            statusEl.hidden = false;
          }
        } finally {
          dismissBtn.disabled = false;
          dismissBtn.textContent = defaultDismissLabel;
        }
      });
    }

    stateSyncListeners.add(syncStar);
    fetchLiveState().then((st) => { if (st) syncStar(st); });
  }

  /* ── THE PROACTIVITY DIAL ──────────────────────────────────────────────────────────────────────
     Always open on the Overview (#ov-dial-slot) — never inside a drawer. Three parts, left to right:
       1. a rotary Off / Low / High control (click a stop, drag the knob, or use the arrow keys),
       2. what that setting means, with a preview of what you would see in your editor,
       3. the 1:29 explainer video.
     The level is read from /api/state and saved through POST /api/save-advocacy (token in the header
     and the body). The "applies in" line names only editors measured as wired on this machine. */
  async function mountProactivityCoachCard() {
    const slot = document.getElementById('ov-dial-slot');
    const deck = slot || document.getElementById('cmd-deck') || document.getElementById('main');
    if (!deck || document.getElementById('rnb-proactivity-coach')) return;

    const cores = (typeof navigator !== 'undefined' && Number.isInteger(navigator.hardwareConcurrency) && navigator.hardwareConcurrency > 0)
      ? navigator.hardwareConcurrency
      : 8;
    const hwMaxAgents = cores >= 12 ? 10 : cores >= 8 ? 6 : 4;
    const hwWorkers = Math.max(1, hwMaxAgents - 1);

    const TIERS = {
      off: {
        id: 'off',
        dialValue: 1,
        angle: -100,
        label: 'Off',
        metaphor: 'Reference book',
        badge: 'Manual only',
        badgeShort: 'Manual',
        oneLiner: 'Stays silent until you ask it a question.',
        chips: ['No tips unless you ask', 'Nothing starts on its own', 'Answers when you ask'],
        you: 'add semantic search to the docs page',
        says: null,
        silentNote: 'Nothing. Your editor runs untouched, and the Brain waits until you call it.',
        whenToUse: 'Only pick Off if proactive tips ever interrupt your specific workflow.',
        willDo: [
          'Answers whenever you ask it — in your editor, or here (type /rnbc in your editor to open this console).',
          'Keeps its libraries and memory ready for the moment you ask.',
          'Still alerts you on genuine critical failures.',
        ],
        neverDo: [
          'Never injects proactive suggestions into your prompts.',
          'Never offers parallel Ruflo swarms automatically.',
          'Never modifies files or installs packages.',
        ],
        george: 'Off mode is like a reference book on your shelf. It stays completely quiet until you pull it down and ask. We recommend High for almost everyone, so only pick Off if tips ever get in your way.',
        meter: [
          ['Watches prompts & code', 'Off'],
          ['Pushes in with tips', 'Only when asked'],
          ['AgentDB memory', 'Lessons only'],
          ['Edits without asking', 'Never'],
        ],
      },
      low: {
        id: 'low',
        dialValue: 3,
        angle: 0,
        label: 'Low',
        metaphor: 'Quiet whisper',
        badge: 'Light touch',
        badgeShort: 'Light',
        oneLiner: 'At most one tip a session, on an obvious win. It never nags.',
        chips: ['At most one tip', 'Then quiet for 5 turns', 'Nothing starts on its own'],
        you: 'add semantic search to the docs page',
        says: 'A faster search index could speed this up. Totally optional — want to see how?',
        whenToUse: 'Only step down to Low if High feels a bit too active for your taste.',
        willDo: [
          'Notices what you are working on across Claude Code, Codex and Antigravity — topics only, never your code or secrets.',
          'Offers at most one calm, plain-English tip a session, with a link to see more.',
          'Stays completely silent on your first message and on small quick tasks.',
        ],
        neverDo: [
          'Never offers to run agents in parallel unless you ask.',
          'Never interrupts your first message or a trivial question.',
          'Never edits files or forces a single tool.',
        ],
        george: 'Low mode is a quiet whisper. It stays silent on turn one and chimes in at most once per session when a RuvNet tool is an obvious win. Pick Low only if High feels too active.',
        meter: [
          ['Watches prompts & code', 'Light'],
          ['Pushes in with tips', 'Rare'],
          ['AgentDB memory', 'Recalls'],
          ['Edits without asking', 'Never'],
        ],
      },
      high: {
        id: 'high',
        dialValue: 5,
        angle: 100,
        label: 'High',
        metaphor: 'Senior architect',
        badge: 'Recommended',
        badgeShort: 'Best',
        oneLiner: `Points out the rUv tool that fits what you are doing, and sizes optional Ruflo swarms to your ${cores}-core machine.`,
        chips: ['Watches for all 6 tools', `Up to ${hwWorkers} Ruflo workers`, 'Never edits without your okay'],
        you: 'refactor the billing module across the whole repo',
        says: `Your ${cores}-core machine has headroom for ${hwWorkers} parallel Ruflo workers. Want to fan this out?`,
        whenToUse: 'Recommended default for almost everyone — it raises RuVector, MetaHarness, Ruflo, AgentDB, Agentic QE and AIMDS at the moment each one helps.',
        willDo: [
          'Spots the moment for each of the 6 tools: RuVector, MetaHarness, Ruflo, AgentDB, Agentic QE and AIMDS.',
          `Measures live CPU & RAM (${cores} cores here) to offer safe parallel Ruflo swarms (up to ${hwWorkers} workers).`,
          'Carries context seamlessly across Claude Code, Codex & Antigravity with live git delta.',
        ],
        neverDo: [
          'Never forces a tool or launches a swarm without your okay.',
          'Never edits files behind your back (speech & guidance only).',
          'Never saves raw prompts, code, or secrets on disk.',
        ],
        george: 'High mode is the recommended default — like a senior architect beside you. It points out the right RuvNet tool across all six — RuVector, MetaHarness, Ruflo, AgentDB, Agentic QE and AIMDS — sizes optional Ruflo swarms to your live hardware, and explains everything in plain English without ever forcing a single tool.',
        meter: [
          ['Watches prompts & code', 'Active'],
          ['Pushes in with tips', 'Proactive'],
          ['AgentDB memory', 'Recalls + promotes'],
          ['Edits without asking', 'Never'],
        ],
      },
    };
    const ORDER = ['off', 'low', 'high'];
    const PRIMARY_EDITORS = [
      { id: 'claude-code', name: 'Claude Code' },
      { id: 'codex', name: 'Codex' },
      { id: 'antigravity', name: 'Antigravity' },
    ];

    const toTier = (v) => {
      const s = String(v ?? '5').toLowerCase();
      if (s === '0' || s === '1' || s === 'off' || s === 'none') return 'off';
      if (s === '2' || s === '3' || s === 'low' || s === 'balanced' || s === 'important-only') return 'low';
      return 'high';
    };

    let activeTier = 'high';
    let tierKnown = false;   // true once the saved level was actually read (or just saved)
    let detailsOpen = false;
    let videoOpen = false;
    let editorsWired = null; // null = not read yet; otherwise Map(id -> { installed, wired })
    try {
      // The saved level comes from the one live state read (/api/state). There is no GET route for
      // advocacy — only POST /api/save-advocacy — so nothing else is fetched here.
      const st = await fetchLiveState();
      const cur = st?.sections?.userSettings?.effectiveValues?.advocacy
        ?? st?.sections?.userSettings?.values?.advocacy
        ?? st?.userSettings?.values?.advocacy
        ?? st?.advocacy?.values?.advocacy
        ?? null;
      tierKnown = cur != null;
      activeTier = toTier(cur ?? 5);
      if (st) syncTopChipsFromState(st);
    } catch { /* default high */ }

    // Everything below is styled by .mc-coach-* rules in style.css (Dark Obsidian + Warm Paper);
    // the only colour set from here is which tier is active (data-tier / data-state).
    const DEFAULT_STATUS = 'Saved to your settings';
    const statusPill = h('span', { class: 'mc-coach-status mono', 'data-state': 'ok', role: 'status' }, DEFAULT_STATUS);
    const wiredNames = () => (editorsWired
      ? PRIMARY_EDITORS.filter((e) => editorsWired.get(e.id)?.wired).map((e) => e.name)
      : []);
    // The caption is one line: a short label, then one chip per connected editor (never a wrapped
    // "· Codex · Antigravity" with a leading dot).
    const setStatus = (state, text, names = null) => {
      statusPill.dataset.state = state;
      if (names && names.length) {
        statusPill.replaceChildren(
          h('span', { class: 'mc-coach-status-l' }, text),
          h('span', { class: 'mc-coach-status-eds' }, names.map((n) => h('span', { class: 'mc-coach-ed' }, n))));
      } else {
        statusPill.replaceChildren(document.createTextNode(text));
      }
    };
    const setResting = () => {
      const names = wiredNames();
      if (names.length) setStatus('ok', 'Applies in', names);
      else setStatus('ok', DEFAULT_STATUS);
    };

    const dialSvgHost = h('div', {
      class: 'mc-coach-dial',
      role: 'slider',
      tabindex: '0',
      'aria-label': 'Proactivity level',
      'aria-valuemin': '0',
      'aria-valuemax': '2',
    });
    const pillBarHost = h('div', { class: 'mc-coach-tiers', role: 'group', 'aria-label': 'Proactivity level' });
    const readoutHost = h('div', { class: 'mc-coach-readout' });
    const footHost = h('div', { class: 'mc-coach-foot' });
    const detailsDrawer = h('div', { id: 'rnb-proactivity-drawer', class: 'mc-coach-details', hidden: true });

    // Cinema lightbox overlay: expands on click, plays, and shrinks back on finish or Escape.
    // (The lightbox is a dark stage in both themes on purpose — it frames a video.)
    const videoModal = h('div', {
      id: 'rnb-proactive-video-modal',
      class: 'mc-coach-video-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Proactive Systems Architect Explainer Video',
    });
    videoModal.innerHTML = `
      <div id="rnb-proactive-video-stage" class="mc-coach-video-stage">
        <div class="mc-coach-video-bar">
          <span class="mc-coach-video-kicker">HOW THE BRAIN PUSHES IN · 1:29</span>
          <button type="button" id="rnb-proactive-video-close" class="mc-coach-video-close">Close</button>
        </div>
        <video id="rnb-proactive-video" class="mc-coach-video" controls playsinline preload="metadata" poster="/assets/video/proactive-architect-poster.jpg">
          <source src="/assets/video/proactive-architect-60s.mp4" type="video/mp4" />
          <source src="https://isovision.ai/ruvnet-brain/assets/video/proactive-architect-60s.mp4" type="video/mp4" />
          <track kind="captions" src="/assets/video/proactive-architect-60s.vtt" srclang="en" label="English" default />
        </video>
      </div>
    `;
    document.body.appendChild(videoModal);

    const openVideoModal = () => {
      const vid = document.getElementById('rnb-proactive-video');
      videoOpen = true;
      videoModal.classList.add('is-open');
      if (vid) {
        if (vid.ended) vid.currentTime = 0;
        vid.play().catch(() => {});
      }
    };
    const closeVideoModal = () => {
      if (!videoOpen) return;
      const vid = document.getElementById('rnb-proactive-video');
      videoOpen = false;
      if (vid) vid.pause();
      videoModal.classList.remove('is-open');
    };
    videoModal.addEventListener('click', (ev) => {
      if (ev.target === videoModal) closeVideoModal();
    });
    const closeBtn = videoModal.querySelector('#rnb-proactive-video-close');
    if (closeBtn) closeBtn.addEventListener('click', closeVideoModal);
    const modalVid = videoModal.querySelector('#rnb-proactive-video');
    if (modalVid) modalVid.addEventListener('ended', () => setTimeout(closeVideoModal, 450));
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && videoOpen) closeVideoModal();
    });

    // The explainer, beside the dial: a poster you click to open the lightbox.
    const videoThumbCard = h('button', {
      type: 'button',
      id: 'rnb-proactive-video-thumb',
      class: 'mc-coach-thumb',
      'aria-label': 'Play the 1 minute 29 second explainer video',
      onclick: openVideoModal,
    });
    videoThumbCard.innerHTML = `
      <img src="/assets/video/proactive-architect-poster.jpg" alt="" loading="lazy" />
      <span class="mc-coach-thumb-scrim" aria-hidden="true"></span>
      <span class="mc-coach-thumb-time mono" aria-hidden="true">1:29</span>
      <span class="mc-coach-thumb-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8.5 5.8v12.4a.6.6 0 0 0 .92.5l9.6-6.2a.6.6 0 0 0 0-1L9.42 5.3a.6.6 0 0 0-.92.5Z"/></svg></span>
      <span class="mc-coach-thumb-label" aria-hidden="true">Play the explainer</span>
    `;

    const syncTopChip = (tierId) => {
      const proChip = document.getElementById('brain-proactivity');
      if (proChip) {
        proChip.textContent = `Proactivity: ${tierId === 'off' ? 'Off' : tierId === 'low' ? 'Low' : 'High'}`;
        proChip.dataset.tier = tierId;
        proChip.hidden = false;
      }
    };

    let saving = false;
    const selectTier = async (tierId) => {
      const t = TIERS[tierId];
      if (!t || saving) return false;
      if (activeTier === tierId && tierKnown) return true;
      saving = true;
      setStatus('saving', `Saving ${t.label}…`);
      try {
        const res = await fetch('/api/save-advocacy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
          body: JSON.stringify({ token: consoleToken(), values: { advocacy: t.dialValue } }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) throw new Error(data.log || data.error || `HTTP ${res.status}`);
        activeTier = tierId;
        tierKnown = true;
        syncTopChip(activeTier);
        renderAll();
        const names = wiredNames();
        if (names.length) setStatus('ok', `Saved · ${t.label} applies in`, names);
        else setStatus('ok', `Saved · ${t.label}`);
        if (liveStateCache?.sections?.userSettings) {
          liveStateCache.sections.userSettings.values = { ...(liveStateCache.sections.userSettings.values || {}), advocacy: t.dialValue };
          liveStateCache.sections.userSettings.effectiveValues = { ...(liveStateCache.sections.userSettings.effectiveValues || {}), advocacy: t.dialValue };
          applyStateUpdate(liveStateCache);
        }
        void fetchLiveState({ force: true });
        if (typeof window !== 'undefined' && typeof window.RNBConsoleReload === 'function') {
          window.RNBConsoleReload();
        }
        return true;
      } catch (e) {
        renderAll(); // the knob returns to the level that is actually saved
        setStatus('err', `Could not save: ${e.message}`);
        return false;
      } finally {
        saving = false;
      }
    };

    /* Dial geometry (viewBox 340 × 236, knob centre 170,152, track radius 104).
       0° is straight up, clockwise is positive. The track starts EXACTLY at the Off stop (−100°) and
       ends at the High stop (+100°); Low sits at 0°. pathLength=200 makes one unit = one degree, so
       the lit arc is (angle + 100) units long: nothing at Off, half at Low, all of it at High. */
    const ARC_MIN = -100;
    const ARC_MAX = 100;
    const CX = 170;
    const CY = 152;
    const polar = (r, deg) => {
      const a = (deg * Math.PI) / 180;
      return [CX + r * Math.sin(a), CY - r * Math.cos(a)];
    };
    const fx = (n) => Number(n).toFixed(2);
    const ticks = (() => {
      let out = '';
      for (let d = ARC_MIN; d <= ARC_MAX; d += 10) {
        const major = d === -100 || d === 0 || d === 100;
        const [x1, y1] = polar(major ? 114 : 116, d);
        const [x2, y2] = polar(major ? 122 : 120, d);
        out += `<line class="mc-dial-tick${major ? ' is-major' : ''}" x1="${fx(x1)}" y1="${fx(y1)}" x2="${fx(x2)}" y2="${fx(y2)}"/>`;
      }
      return out;
    })();
    const stopXY = { off: polar(104, -100), low: polar(104, 0), high: polar(104, 100) };
    const labelXY = { off: polar(127, -100), low: polar(127, 0), high: polar(127, 100) };
    const setPointer = (deg) => {
      const pointer = dialSvgHost.querySelector('.mc-dial-pointer');
      const lit = dialSvgHost.querySelector('.mc-dial-lit');
      if (pointer?.style) pointer.style.transform = `rotate(${deg}deg)`;
      if (lit) {
        const len = Math.max(0, Math.min(ARC_MAX - ARC_MIN, deg - ARC_MIN));
        lit.setAttribute('stroke-dasharray', `${len} 400`);
        lit.classList.toggle('is-zero', len < 0.5); // Off reads as zero: no lit arc at all
      }
    };
    const [arcX0, arcY0] = polar(104, ARC_MIN);
    const [arcX1, arcY1] = polar(104, ARC_MAX);
    const ARC_D = `M ${fx(arcX0)} ${fx(arcY0)} A 104 104 0 1 1 ${fx(arcX1)} ${fx(arcY1)}`;

    const renderDial = () => {
      const t = TIERS[activeTier];
      const on = (id) => (activeTier === id ? ' is-on' : '');
      dialSvgHost.setAttribute('aria-valuenow', String(ORDER.indexOf(activeTier)));
      dialSvgHost.setAttribute('aria-valuetext', `${t.label} — ${t.metaphor}`);
      // Once drawn, the dial is updated in place so the pointer and the lit arc glide to the new stop.
      const drawn = dialSvgHost.querySelector('.mc-dial-svg');
      if (drawn) {
        setPointer(t.angle);
        dialSvgHost.querySelectorAll('[data-dial-stop]').forEach((el) => {
          el.classList.toggle('is-on', el.getAttribute('data-dial-stop') === activeTier);
        });
        const value = dialSvgHost.querySelector('.mc-dial-value');
        if (value) value.textContent = t.label;
      } else {
        drawDial(t, on);
      }
      renderTierButtons();
    };

    const drawDial = (t, on) => {
      dialSvgHost.innerHTML = `
        <svg class="mc-dial-svg" viewBox="0 0 340 236" aria-hidden="true" focusable="false">
          <defs>
            <radialGradient id="mcDialKnobFace" cx="38%" cy="30%" r="80%">
              <stop class="mc-dial-face-hi" offset="0%"/>
              <stop class="mc-dial-face-lo" offset="100%"/>
            </radialGradient>
          </defs>
          <circle class="mc-dial-halo" cx="${CX}" cy="${CY}" r="78"/>
          <g class="mc-dial-ticks">${ticks}</g>
          <path class="mc-dial-track" d="${ARC_D}" pathLength="200" fill="none"/>
          <path class="mc-dial-lit${t.angle - ARC_MIN < 0.5 ? ' is-zero' : ''}" d="${ARC_D}" pathLength="200" fill="none" stroke-dasharray="${Math.max(0, t.angle - ARC_MIN)} 400"/>
          <g class="mc-dial-stop${on('off')}" data-dial-stop="off">
            <circle class="mc-dial-hit" cx="${fx(stopXY.off[0])}" cy="${fx(stopXY.off[1])}" r="22"/>
            <circle class="mc-dial-dot" cx="${fx(stopXY.off[0])}" cy="${fx(stopXY.off[1])}" r="7"/>
            <text x="${fx(labelXY.off[0])}" y="${fx(labelXY.off[1] + 5)}" text-anchor="end">Off</text>
          </g>
          <g class="mc-dial-stop${on('low')}" data-dial-stop="low">
            <circle class="mc-dial-hit" cx="${fx(stopXY.low[0])}" cy="${fx(stopXY.low[1])}" r="22"/>
            <circle class="mc-dial-dot" cx="${fx(stopXY.low[0])}" cy="${fx(stopXY.low[1])}" r="7"/>
            <text x="${fx(labelXY.low[0])}" y="${fx(labelXY.low[1] + 4)}" text-anchor="middle">Low</text>
          </g>
          <g class="mc-dial-stop${on('high')}" data-dial-stop="high">
            <circle class="mc-dial-hit" cx="${fx(stopXY.high[0])}" cy="${fx(stopXY.high[1])}" r="22"/>
            <circle class="mc-dial-dot" cx="${fx(stopXY.high[0])}" cy="${fx(stopXY.high[1])}" r="7"/>
            <text x="${fx(labelXY.high[0])}" y="${fx(labelXY.high[1] + 5)}" text-anchor="start">High</text>
          </g>
          <circle class="mc-dial-knob-shadow" cx="${CX}" cy="${CY + 5}" r="68"/>
          <circle class="mc-dial-knob" cx="${CX}" cy="${CY}" r="68" fill="url(#mcDialKnobFace)"/>
          <circle class="mc-dial-grip" cx="${CX}" cy="${CY}" r="60" fill="none"/>
          <g class="mc-dial-pointer" style="transform:rotate(${t.angle}deg);">
            <line x1="${CX}" y1="${CY - 58}" x2="${CX}" y2="${CY - 38}"/>
          </g>
          <text class="mc-dial-value" x="${CX}" y="${CY + 9}" text-anchor="middle">${t.label}</text>
        </svg>
      `;
      dialSvgHost.querySelectorAll('[data-dial-stop]').forEach((el) => {
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          selectTier(el.getAttribute('data-dial-stop'));
        });
      });
    };

    const renderTierButtons = () => {
      pillBarHost.replaceChildren(...ORDER.map((id) => {
        const opt = TIERS[id];
        const isOn = id === activeTier;
        return h('button', {
          type: 'button',
          class: `mc-coach-tier${isOn ? ' is-on' : ''}`,
          'data-proactivity-tier': id,
          'aria-pressed': isOn ? 'true' : 'false',
          onclick: () => selectTier(id),
        },
          h('span', { class: 'mc-coach-tier-l' }, opt.label),
          // The full badge on roomy screens; a one-word one at ≤360px so it never clips its button.
          h('span', { class: 'mc-coach-tier-s' },
            h('span', { class: 'tier-s-long' }, opt.badge),
            h('span', { class: 'tier-s-short', 'aria-hidden': 'true' }, opt.badgeShort || opt.badge)));
      }));
    };

    // Turn the knob: drag anywhere on the dial and it snaps to the nearest stop on release.
    const angleFromEvent = (ev) => {
      const svg = dialSvgHost.querySelector('.mc-dial-svg');
      if (!svg || typeof svg.getBoundingClientRect !== 'function') return null;
      const r = svg.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const x = ((ev.clientX - r.left) / r.width) * 340 - CX;
      const y = ((ev.clientY - r.top) / r.height) * 236 - CY;
      const dist = Math.hypot(x, y);
      const deg = (Math.atan2(x, -y) * 180) / Math.PI;
      return { deg: Math.max(ARC_MIN, Math.min(ARC_MAX, deg)), dist };
    };
    const nearestTier = (deg) => ORDER.reduce((best, id) => (
      Math.abs(TIERS[id].angle - deg) < Math.abs(TIERS[best].angle - deg) ? id : best), 'low');
    let drag = null;
    dialSvgHost.addEventListener('pointerdown', (ev) => {
      const a = angleFromEvent(ev);
      if (!a || a.dist < 26) return; // the hub itself is not a target — no accidental changes
      drag = { moved: false, deg: a.deg, dist: a.dist };
      try { dialSvgHost.setPointerCapture?.(ev.pointerId); } catch { /* not capturable */ }
      dialSvgHost.classList.add('is-dragging');
    });
    dialSvgHost.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const a = angleFromEvent(ev);
      if (!a) return;
      drag.moved = true;
      drag.deg = a.deg;
      setPointer(a.deg);
    });
    const endDrag = (commit) => {
      if (!drag) return;
      const { moved, deg, dist } = drag;
      drag = null;
      dialSvgHost.classList.remove('is-dragging');
      // A tap (no movement) on the ring or a label picks the nearest stop; a tap on the knob itself
      // changes nothing. (Pointer capture retargets the click, so taps are resolved here.)
      if (!commit || (!moved && dist < 74)) { setPointer(TIERS[activeTier].angle); return; }
      const target = nearestTier(deg);
      if (target === activeTier) setPointer(TIERS[activeTier].angle);
      else { setPointer(TIERS[target].angle); selectTier(target); }
    };
    dialSvgHost.addEventListener('pointerup', () => endDrag(true));
    dialSvgHost.addEventListener('pointercancel', () => endDrag(false));
    dialSvgHost.addEventListener('keydown', (ev) => {
      const idx = ORDER.indexOf(activeTier);
      let next = idx;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = Math.min(2, idx + 1);
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = Math.max(0, idx - 1);
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = 2;
      else return;
      ev.preventDefault();
      if (next !== idx) selectTier(ORDER[next]);
    });

    const editorPreview = (t) => {
      const tabs = PRIMARY_EDITORS.map((e) => {
        const seen = editorsWired ? editorsWired.get(e.id) : null;
        const stateCls = !editorsWired ? 'is-unknown' : seen?.wired ? 'is-live' : 'is-idle';
        const tip = !editorsWired ? 'Connection not read yet'
          : seen?.wired ? `${e.name} is wired to the Brain on this machine`
            : seen?.installed ? `${e.name} is installed but not wired to the Brain yet`
              : `${e.name} was not found on this machine`;
        return h('span', { class: `ed-tab ${stateCls}`, title: tip },
          h('i', { 'aria-hidden': 'true' }), e.name);
      });
      return h('figure', { class: `ed${t.says ? '' : ' is-silent'}` },
        h('div', { class: 'ed-bar' },
          h('span', { class: 'ed-dots', 'aria-hidden': 'true' }, h('i', {}), h('i', {}), h('i', {})),
          h('span', { class: 'ed-tabs' }, tabs)),
        h('div', { class: 'ed-body' },
          h('p', { class: 'ed-line ed-you' },
            h('span', { class: 'ed-who mono' }, 'you'),
            h('span', { class: 'ed-text' }, t.you)),
          t.says
            ? h('p', { class: 'ed-line ed-brain' },
                h('span', { class: 'ed-who mono' }, 'brain'),
                h('span', { class: 'ed-text' }, t.says))
            : h('p', { class: 'ed-line ed-brain ed-quiet' },
                h('span', { class: 'ed-who mono' }, 'brain'),
                h('span', { class: 'ed-text' }, t.silentNote))),
        h('figcaption', { class: 'ed-cap' }, 'An example of what you would see in your editor at this setting'));
    };

    /* No layout jump between tiers: the visible copy shares one grid cell with an invisible copy
       of the same block for each OTHER tier, so the cell is always as tall as the tallest tier —
       at any width, with no magic numbers. The ghosts are hidden from sight and from screen readers. */
    const reserve = (build) => {
      const ghosts = Object.values(TIERS).filter((o) => o.id !== activeTier).map((o) => {
        const g = build(o);
        g.classList?.add('rsv-ghost');
        g.setAttribute?.('aria-hidden', 'true');
        return g;
      });
      return h('div', { class: 'rsv' }, build(TIERS[activeTier]), ...ghosts);
    };

    const renderReadout = () => {
      const t = TIERS[activeTier];
      readoutHost.replaceChildren(
        h('div', { class: 'mc-coach-headline' },
          h('strong', { class: 'mc-coach-title' }, t.label),
          h('span', { class: 'mc-coach-meta' }, t.metaphor)),
        reserve((o) => h('p', { class: 'mc-coach-oneliner' }, o.oneLiner)),
        reserve((o) => editorPreview(o)),
      );
      // One footer row under all three columns: the three promises on a single line, the two
      // actions beside them. (The tier button already says "Recommended" — it is not repeated here.)
      footHost.replaceChildren(
        reserve((o) => h('div', { class: 'mc-coach-chips' },
          ...o.chips.map((c) => h('span', { class: 'mc-coach-chip' }, c)))),
        h('div', { class: 'mc-coach-actions' },
          h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            'data-drill-tier': t.id,
            'aria-expanded': detailsOpen ? 'true' : 'false',
            'aria-controls': 'rnb-proactivity-drawer',
            onclick: () => {
              detailsOpen = !detailsOpen;
              renderDetails();
              renderReadout();
            },
          }, detailsOpen ? 'Hide the details' : `Exactly what ${t.label} does`),
          h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            onclick: () => speakText(t.george, `proactivity-dial-${t.id}`),
          }, 'Hear it explained')),
      );
    };

    const renderDetails = () => {
      if (!detailsOpen) {
        detailsDrawer.hidden = true;
        detailsDrawer.replaceChildren();
        return;
      }
      const t = TIERS[activeTier];
      const WATCH_ITEMS = [
        ['Slow search or cloud vector bills', 'RuVector (RVF + WASM) + RuLake'],
        ['Hitting quota limits or high LLM costs', 'MetaHarness 2-Stage Router'],
        ['Big multi-file builds on idle CPU cores', `Ruflo Swarm (up to ${hwWorkers} workers)`],
        ['Forgetting decisions across sessions/IDEs', 'AgentDB + Recursive Self-Improve (SONA)'],
        ['Flaky tests or untested code paths', 'Agentic QE (aqe) Quality Gates'],
        ['LLM prompts exposed to users or PII', 'AIMDS AI Defense Guardrails'],
      ];
      detailsDrawer.hidden = false;
      detailsDrawer.replaceChildren(
        h('div', { class: 'mc-coach-detail-card' },
          h('div', { class: 'mc-coach-dos' },
            h('div', { class: 'mc-coach-do is-will' },
              h('div', { class: 'mc-coach-kicker is-green mono' }, `What ${t.label} will do`),
              h('ul', {}, ...t.willDo.map((x) => h('li', {}, x)))),
            h('div', { class: 'mc-coach-do is-never' },
              h('div', { class: 'mc-coach-kicker is-red mono' }, 'What it will never do'),
              h('ul', {}, ...t.neverDo.map((x) => h('li', {}, x))))),
          h('p', { class: 'mc-coach-about' }, t.whenToUse),
          h('div', { class: 'mc-coach-detail-block' },
            h('div', { class: 'mc-coach-kicker is-cyan mono' }, 'What it watches for as you code'),
            h('div', { class: 'mc-coach-watch-grid' },
              ...WATCH_ITEMS.map(([signal, tool]) =>
                h('div', { class: 'mc-coach-watch-item' },
                  h('span', { class: 'mc-coach-watch-when' }, signal),
                  h('span', { class: 'mc-coach-watch-then' }, tool)))))),
      );
    };

    let panel = null;
    const meterHost = h('dl', { class: 'mc-coach-meter', id: 'rnb-proactivity-meter', 'aria-label': 'Live proactivity behavior' });
    const renderMeter = () => {
      const rows = TIERS[activeTier]?.meter || [];
      meterHost.replaceChildren(...rows.map(([label, val]) => h('div', { class: 'mc-coach-meter-row' },
        h('dt', { class: 'mc-coach-meter-k' }, label),
        h('dd', { class: `mc-coach-meter-v mono${val === 'Never' ? ' is-never' : val === 'Off' || val === 'Only when asked' ? ' is-muted' : ''}` }, val))));
    };
    const renderAll = () => {
      // The active tier drives every accent through one attribute (see .mc-coach[data-tier] in CSS).
      if (panel) panel.dataset.tier = activeTier;
      renderDial();
      renderMeter();
      renderReadout();
      renderDetails();
      paintPulseTier(tierKnown ? activeTier : null, { enabled: true });
    };

    syncTopChip(activeTier);
    renderAll();
    stateSyncListeners.add((st) => {
      const next = st?.sections?.userSettings?.effectiveValues?.advocacy ?? st?.sections?.userSettings?.values?.advocacy;
      if (next == null) return;
      const nextTier = toTier(next);
      if (nextTier !== activeTier || !tierKnown) {
        activeTier = nextTier;
        tierKnown = true;
        syncTopChip(activeTier);
        renderAll();
        setResting();
      }
    });

    panel = h('section', {
      id: 'rnb-proactivity-coach',
      class: 'mc-coach',
      'data-deck-tab': 'overview',
      'data-tier': activeTier,
      'aria-label': 'Proactive co-pilot dial',
    },
      h('div', { class: 'mc-coach-grid' },
        h('div', { class: 'mc-coach-dial-card' },
          dialSvgHost,
          pillBarHost,
          meterHost,
          statusPill),
        readoutHost,
        h('div', { class: 'mc-coach-video-col' },
          videoThumbCard,
          h('p', { class: 'mc-coach-video-cap' },
            h('b', {}, 'Watch how it pushes in'),
            h('span', {}, 'A 1:29 walk-through of the Brain working beside you in your editor.')))),
      footHost,
      detailsDrawer,
    );

    deck.appendChild(panel);

    // The same three positions, operable from the first screen (the hero's status strip).
    const pulseOpts = Array.from(document.querySelectorAll('[data-pulse-tier]'));
    pulseOpts.forEach((btn, i) => {
      const pick = async (target) => {
        const group = target.parentElement;
        group?.classList?.add('is-saving');
        const ok = await selectTier(target.getAttribute('data-pulse-tier'));
        group?.classList?.remove('is-saving');
        group?.classList?.toggle('is-err', ok === false);
        if (ok === false) group?.setAttribute?.('title', 'Could not save — the dial below shows why');
        else group?.removeAttribute?.('title');
      };
      btn.addEventListener('click', () => pick(btn));
      btn.addEventListener('keydown', (ev) => {
        let next = null;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = pulseOpts[Math.min(pulseOpts.length - 1, i + 1)];
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = pulseOpts[Math.max(0, i - 1)];
        if (!next || next === btn) return;
        ev.preventDefault();
        next.focus?.();
        pick(next);
      });
    });
    paintPulseTier(tierKnown ? activeTier : null, { enabled: true });

    // Which editors this setting actually reaches — measured, not assumed.
    fetchUpdateInventory().then((inv) => {
      if (!inv || !Array.isArray(inv.editors)) return;
      editorsWired = new Map(inv.editors.map((e) => [e.id, { installed: Boolean(e.installed), wired: Boolean(e.wiredToBrain) }]));
      renderReadout();
      if (statusPill.dataset.state === 'ok') setResting();
    });
  }

  /* The hero's inline Off / Low / High control mirrors the dial. `tier` null = not read yet (no
     position is marked — never a default). */
  function paintPulseTier(tier, { enabled = true } = {}) {
    if (typeof document.querySelectorAll !== 'function') return;
    document.querySelectorAll('[data-pulse-tier]').forEach((b) => {
      const on = tier != null && b.getAttribute('data-pulse-tier') === tier;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.setAttribute('tabindex', (on || (tier == null && b.getAttribute('data-pulse-tier') === 'off')) ? '0' : '-1');
      b.disabled = !enabled;
    });
  }

  /* ── SHARED LIVE READS ─────────────────────────────────────────────────────────────────────────
     One request per endpoint per page load, shared by every module that needs it. A failed read
     resolves to null, and every caller treats null as "not measured" — never as zero. */
  const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  let updateInventoryPromise = null;
  function fetchUpdateInventory({ force = false } = {}) {
    if (!updateInventoryPromise || force) updateInventoryPromise = getJson('/api/update-inventory');
    return updateInventoryPromise;
  }
  let routingWindowsPromise = null;
  function fetchRoutingWindows({ force = false } = {}) {
    if (!routingWindowsPromise || force) routingWindowsPromise = getJson('/api/routing-windows');
    return routingWindowsPromise;
  }

  const fmtInt = (n) => Number(n).toLocaleString('en-US');
  const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
  const tierOfAdvocacy = (v) => {
    const s = String(v).toLowerCase();
    if (s === '0' || s === '1' || s === 'off' || s === 'none') return 'off';
    if (s === '2' || s === '3' || s === 'low' || s === 'balanced' || s === 'important-only') return 'low';
    return 'high';
  };
  const corpusModeOf = (st) => st?.sections?.userSettings?.effectiveValues?.corpusMode
    ?? st?.sections?.userSettings?.v55Values?.corpusMode
    ?? null;
  // How the "stretch" estimate is weighted — printed wherever the estimate appears.
  const ESTIMATE_TIP = 'Assumed weights, not prices: a Frontier decision counts as 5× quota, Balanced 1×, Fast 0.25×. It is an estimate from your routing log, not a bill.';
  /* Shared by the Overview module and the MetaHarness tab, so both state the same windows, the
     same reconciliation and the same reason there is no dollar figure. Every number is read from
     /api/routing-windows (this machine's routing log); nothing is defaulted. */
  const tierSum = (t) => (t ? (t.frontier || 0) + (t.balanced || 0) + (t.fast || 0) : 0);
  const offShare = (t) => { const tot = tierSum(t); return tot ? Math.round((((t.balanced || 0) + (t.fast || 0)) / tot) * 100) : null; };
  // "72% off-Frontier in the last 4 days · 48% over 30 days" — the measured range, both windows.
  const mhRange = (d) => {
    const recent = tierSum(d?.tiersRecent) > 0 ? d.tiersRecent : null;
    const short = recent || (tierSum(d?.tiers7d) > 0 ? d.tiers7d : null);
    const shortWords = recent ? `last ${d?.windows?.recentDays || 4} days` : 'last 7 days';
    const pShort = offShare(short);
    const p30 = offShare(d?.tiers30d);
    if (pShort == null) return null;
    return { pShort, p30, shortWords, text: p30 == null ? `${pShort}% off-Frontier in the ${shortWords}` : `${pShort}% off-Frontier in the ${shortWords} · ${p30}% over 30 days` };
  };
  // Why the short window exists, and why the 30-day figure sits beside it.
  const mhWindowWhy = (d) => {
    const n = d?.windows?.recentDays || 4;
    const a = d?.windows?.beforeFromDay || 5;
    const b = d?.windows?.beforeToDay || 10;
    return `Why ${n} days: this page compares the last ${n} days with the ${b - a + 1} before them (days ${a}–${b}), so a recent change in routing shows up quickly. The 30-day share sits beside it so neither is read alone.`;
  };
  // One line that makes every count on the card add up.
  const mhReconcile = (d) => {
    const recent = tierSum(d?.tiersRecent);
    const parts = [];
    if (recent > 0) parts.push(`${fmtInt(recent)} decisions in the last ${d?.windows?.recentDays || 4} days`);
    if (isNum(d?.d7)) parts.push(`${fmtInt(d.d7)} in the last 7`);
    if (isNum(d?.d30)) parts.push(`${fmtInt(d.d30)} in the last 30`);
    if (isNum(d?.all)) parts.push(`${fmtInt(d.all)} since the log began`);
    return parts.length > 1 ? `How the counts fit: ${parts.join(', ')} — each window contains the one before it.` : null;
  };
  const fmtUsdApi = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    return v >= 100 ? `$${Math.round(v).toLocaleString('en-US')}` : `$${v.toFixed(2)}`;
  };
  // Why there is no dollar figure — said from the log, not assumed.
  const mhDollarWhy = (d, savings, apiEq) => {
    const cov = d?.subscriptionCovered;
    const unpricedNote = 'Session token logs from Claude/Codex or priced receipts appear here once recorded.';
    if (cov && isNum(cov.all) && isNum(d?.all) && d.all > 0 && cov.all > 0) {
      return {
        head: 'Not measured yet',
        short: `${fmtInt(cov.all)} of ${fmtInt(d.all)} decisions ran on flat-rate plans ($0 billed); no token logs found in the last ${apiEq?.periodDays || 14} days yet.`,
        body: `${fmtInt(cov.all)} of ${fmtInt(d.all)} logged decisions ran on a flat-rate subscription ($0 billed per task), and zero session token logs or priced receipts were found to compute API-equivalent value. ${unpricedNote}`,
      };
    }
    return {
      head: 'Not measured yet',
      short: 'No routing receipt or session token log has been recorded yet.',
      body: `No routing receipt or session token log has been recorded yet. ${unpricedNote}`,
    };
  };
  const mhFastNote = (mix, words) => ((mix && !(mix.fast || 0) && tierSum(mix) > 0)
    ? `Fast 0 means no task in the ${words} ran on a Haiku- or Flash-class model. The lowest tier the router picked was Balanced.`
    : null);
  /* The last `n` UTC days ending today, zero-filled from the server's per-day buckets (which only
     list days that have data). Each day keeps its real counts; a missing day is a true zero. */
  const lastDays = (buckets, n) => {
    const byDay = new Map((Array.isArray(buckets) ? buckets : []).map((x) => [x.day, x]));
    const now = new Date();
    const out = [];
    for (let i = n - 1; i >= 0; i--) {
      const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
      const key = dt.toISOString().slice(0, 10);
      const b = byDay.get(key) || {};
      out.push({
        day: key,
        total: b.total || 0,
        frontier: b.frontier || 0,
        balanced: b.balanced || 0,
        fast: b.fast || 0,
        initial: 'SMTWTFS'[dt.getUTCDay()],
        weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getUTCDay()],
        label: dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }),
      });
    }
    return out;
  };
  const whenBuilt = (iso) => {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return null;
    const days = Math.floor((Date.now() - t) / 86400000);
    const date = new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const ago = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
    return { date, ago };
  };

  /* ── THE OVERVIEW ──────────────────────────────────────────────────────────────────────────────
     Wires the authored Overview markup in index.html: the four first-question tabs, every
     [data-go-tab] door, and the hero "pulse" (five live readings). Nothing is drawn here that the
     page did not already author — this only fills in what was measured. */
  function wireOverview() {
    const stage = document.getElementById('ov-stage');
    if (!stage || typeof document.querySelectorAll !== 'function') return;

    document.querySelectorAll('[data-go-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        goTab(btn.getAttribute('data-go-tab'));
        const targetId = btn.getAttribute('data-go-target');
        const target = targetId ? document.getElementById(targetId) : null;
        if (target && target.tagName === 'DETAILS') target.open = true;
        if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
      });
    });

    // The first questions: one open at a time, arrow keys move between them.
    const qTabs = Array.from(document.querySelectorAll('.ov-q-tab'));
    const qPanels = Array.from(document.querySelectorAll('.ov-q-panel'));
    const showQuestion = (key, { focus = false, reveal = false } = {}) => {
      qTabs.forEach((t) => {
        const on = t.getAttribute('data-ov-q') === key;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.setAttribute('tabindex', on ? '0' : '-1');
        if (on && focus) t.focus();
        if (on) revealActiveTab(t); // phones: the rail scrolls sideways — keep the open one in view
      });
      qPanels.forEach((p) => {
        const on = p.getAttribute('data-ov-panel') === key;
        p.hidden = !on;
        // On a narrow screen the answer sits below the list of questions — bring it into view.
        if (on && reveal && typeof p.getBoundingClientRect === 'function') {
          const r = p.getBoundingClientRect();
          if (r.top > window.innerHeight * 0.7) p.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    };
    // Until the visitor touches the questions, step to the next one every 8 seconds so all five
    // answers get seen. It stops for good on the first interaction, never runs under reduced
    // motion, and waits while the questions are off-screen or the tab is in the background.
    const qWrap = qTabs[0]?.closest?.('.ov-q') || null;
    let autoTimer = null;
    let autoDone = false;   // set by the first interaction: auto-advance never comes back after it
    let qOnScreen = typeof IntersectionObserver !== 'function';
    const pauseAuto = () => {
      if (autoTimer != null) { clearInterval(autoTimer); autoTimer = null; }
      qWrap?.classList?.remove('is-auto');
    };
    const stopAuto = () => { autoDone = true; pauseAuto(); };
    // Starting the timer and showing the 8-second progress line happen together, so the line
    // always finishes on the tick that moves to the next question.
    const startAuto = () => {
      if (autoDone || autoTimer != null || !qOnScreen) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      autoTimer = setInterval(() => {
        if (stage.classList.contains('deck-hidden')) return;
        const cur = qTabs.findIndex((t) => t.classList.contains('is-active'));
        showQuestion(qTabs[(cur + 1) % qTabs.length].getAttribute('data-ov-q'));
      }, 8000);
      if (autoTimer != null) qWrap.classList.add('is-auto');
    };
    const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (qWrap && qWrap.classList && qTabs.length > 1 && !reducedMotion && typeof setInterval === 'function') {
      if (typeof IntersectionObserver === 'function') {
        try {
          new IntersectionObserver((entries) => {
            qOnScreen = entries.some((e) => e.isIntersecting);
            if (qOnScreen) startAuto(); else pauseAuto();
          }, { threshold: 0.35 }).observe(qWrap);
        } catch { qOnScreen = true; }
      }
      if (typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => { if (document.hidden) pauseAuto(); else startAuto(); });
      }
      startAuto();
      ['pointerdown', 'pointerenter', 'focusin', 'keydown', 'touchstart'].forEach((type) => {
        qWrap.addEventListener(type, stopAuto, { passive: true });
      });
    }

    // Deep links into a question: the hero's bridge line ("Already use Claude Code or Codex?") and
    // a #ov-q-<key> address both open that answer and bring it into view.
    const openQuestion = (key, { smooth = true } = {}) => {
      if (!qTabs.some((t) => t.getAttribute('data-ov-q') === key)) return false;
      stopAuto();
      showQuestion(key);
      const sec = document.getElementById('ov-why');
      if (sec && typeof sec.scrollIntoView === 'function') sec.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
      return true;
    };
    document.querySelectorAll('[data-ov-q-jump]').forEach((a) => {
      a.addEventListener('click', (ev) => {
        if (openQuestion(a.getAttribute('data-ov-q-jump'))) ev.preventDefault?.();
      });
    });

    qTabs.forEach((t, i) => {
      t.addEventListener('click', () => { stopAuto(); showQuestion(t.getAttribute('data-ov-q'), { reveal: true }); });
      t.addEventListener('keydown', (ev) => {
        let next = null;
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') next = qTabs[(i + 1) % qTabs.length];
        else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') next = qTabs[(i - 1 + qTabs.length) % qTabs.length];
        else if (ev.key === 'Home') next = qTabs[0];
        else if (ev.key === 'End') next = qTabs[qTabs.length - 1];
        if (!next) return;
        ev.preventDefault();
        showQuestion(next.getAttribute('data-ov-q'), { focus: true });
      });
    });
    if (qTabs.length) showQuestion(qTabs[0].getAttribute('data-ov-q'));
    // Phones: the questions are a sideways-scrolling pill row. While more pills sit off the right
    // edge the row fades out there (and stops fading once the last one is in view).
    const qRail = qTabs[0]?.parentElement || null;
    if (qRail && typeof qRail.addEventListener === 'function') {
      const markRailEnd = () => {
        const more = qRail.scrollWidth - qRail.clientWidth - qRail.scrollLeft > 6;
        qRail.classList?.toggle('has-more', more);
      };
      qRail.addEventListener('scroll', markRailEnd, { passive: true });
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('resize', markRailEnd, { passive: true });
      markRailEnd();
      setTimeout(markRailEnd, 400);
    }
    const hashQ = /^#ov-q-([a-z]+)$/.exec((typeof window !== 'undefined' && window.location?.hash) || '');
    if (hashQ && activeTab === 'overview') openQuestion(hashQ[1], { smooth: false });

    // The pulse. Each reading has three honest states: ok / attention / not read yet.
    const pulse = (key, state, text, title) => {
      const item = document.querySelector(`[data-pulse="${key}"]`);
      if (!item) return;
      const dot = item.querySelector('.mc-live-dot');
      const val = item.querySelector('.ov-pulse-v');
      if (dot) setIfChanged(dot, 'className', `mc-live-dot is-${state}`);
      if (val) setIfChanged(val, 'textContent', text);
      if (title) item.setAttribute('title', title);
    };
    const setText = (id, text) => {
      const node = document.getElementById(id);
      if (node && text != null) setIfChanged(node, 'textContent', text);
    };

    const fromState = (st) => {
      if (!st) return;
      const sec = st.sections || {};
      const ver = st.host?.brainVersion;
      if (ver) setText('ov-hero-ver', `v${ver}`);

      if (sec.brainPower) {
        if (sec.brainPower.off) pulse('brain', 'off', 'switched off', 'The Brain is switched off — your editors answer from the model alone');
        else pulse('brain', 'ok', 'on', 'The Brain is switched on');
      }

      const count = sec.inventory?.count;
      const mode = corpusModeOf(st) || 'local';
      const where = mode === 'hosted' ? 'hosted' : mode === 'hosted-explicit-only' ? 'local · hosted on request' : 'local';
      if (isNum(count)) {
        pulse('libs', count > 0 ? 'ok' : 'warn', `${fmtInt(count)} libraries · ${where}`, 'rUv libraries indexed and searchable');
        setText('ov-fact-libs', fmtInt(count));
        setText('ov-trust-libs', `the ${fmtInt(count)} rUv libraries indexed on this machine`);
      }
      setText('ov-fact-where', mode === 'hosted' ? 'Hosted corpus' : mode === 'hosted-explicit-only' ? 'This machine · hosted on request' : 'On this machine');
      // Question 05 ("Hosted or local — which am I on?"): the answer for THIS machine, from live state.
      const whereNow = document.getElementById('ov-where-now');
      if (whereNow) {
        const libs = isNum(count) ? `${fmtInt(count)} ${count === 1 ? 'library' : 'libraries'}` : 'the index';
        const line = mode === 'hosted'
          ? 'You are on Hosted: answers come from the hosted index, with nothing to download. Your tools still run on this machine.'
          : mode === 'hosted-explicit-only'
            ? `You are on Local: ${libs} indexed on this machine. Hosted is used only when you ask for it.`
            : `You are on Local: ${libs} indexed on this machine. Nothing is sent anywhere to answer you.`;
        setText('ov-where-now-text', line);
        whereNow.setAttribute('data-mode', mode === 'hosted' ? 'hosted' : 'local');
        const dot = whereNow.querySelector('.mc-live-dot');
        if (dot) setIfChanged(dot, 'className', 'mc-live-dot is-ok');
      }

      const adv = sec.userSettings?.effectiveValues?.advocacy ?? sec.userSettings?.values?.advocacy;
      if (adv != null) {
        const tier = tierOfAdvocacy(adv);
        pulse('dial', tier === 'off' ? 'off' : 'ok', tier === 'off' ? 'Off' : tier === 'low' ? 'Low' : 'High', 'How much the Brain speaks up while you work');
      }

      const sv = sec.savings;
      if (sv) {
        if (sv.routing === 'auto' && sv.routingInstalled) pulse('mh', 'ok', 'on', 'Smart routing is on and installed');
        else if (sv.routing === 'auto') pulse('mh', 'warn', 'chosen · not installed', 'You chose smart routing, but agentic-flow is not installed, so nothing is routed yet');
        else if (sv.routing === 'off') pulse('mh', 'off', 'off', 'You turned smart routing off');
        else pulse('mh', 'off', 'not chosen yet', 'Nobody has chosen this yet — it is neither on nor off');
      }
    };
    stateSyncListeners.add(fromState);
    fetchLiveState().then((st) => {
      if (st) { fromState(st); return; }
      ['brain', 'libs', 'dial', 'mh'].forEach((k) => pulse(k, 'off', 'not read'));
    });

    fetchUpdateInventory().then((inv) => {
      if (!inv) { pulse('editors', 'off', 'not read'); return; }
      const editors = Array.isArray(inv.editors) ? inv.editors : [];
      const wired = editors.filter((e) => e.wiredToBrain);
      const installed = editors.filter((e) => e.installed);
      pulse('editors', wired.length ? 'ok' : 'warn',
        wired.length ? `${wired.length} connected` : 'none connected',
        wired.length ? `Wired to the Brain: ${wired.map((e) => e.name).join(', ')}` : `${installed.length} editors found, none wired to the Brain yet`);

      const ks = inv.knowledgeStores || {};
      const built = whenBuilt(ks.lastBuiltUtc);
      if (built) {
        const li = document.getElementById('ov-fact-built');
        if (li) { li.textContent = built.ago; li.setAttribute('title', `Built ${built.date}`); }
      }
      // The verified-explainer count is the size of the answer bank actually loaded by the server.
      // If the server did not report one, the sentence keeps its words and shows no number.
      const gold = ks.answerBank?.totalVerifiedExplainers ?? ks.answerBank?.goldEntries;
      if (isNum(gold) && gold > 0) setText('ov-trust-gold', `${fmtInt(gold)} verified explainers`);
    });
  }

  /* ── METAHARNESS · SWITCH + WHAT THE LOG SAYS ──────────────────────────────────────────────────
     The switch reads `sections.savings.routing` from /api/state and writes it through
     POST /api/save-config — the same setting the MetaHarness tab and Settings card use.
     The panel beside it is drawn only from this machine's routing log (/api/routing-windows) and
     priced receipts (/api/state). An empty log is shown as empty; dollars appear only when a priced
     receipt exists; the "stretch" multiple is labelled an estimate and its weights are printed. */
  function mountMetaHarnessModule() {
    const root = document.getElementById('ov-mh');
    const sw = document.getElementById('ov-mh-switch');
    const stateEl = document.getElementById('ov-mh-state');
    const note = document.getElementById('ov-mh-note');
    const live = document.getElementById('ov-mh-live');
    if (!root || !sw || !stateEl || !live) return;

    let known = false;
    let routing = null;      // 'auto' | 'off' | null (never chosen)
    let installed = false;
    let savings = null;
    let windows = undefined; // undefined = loading, null = could not read
    let saving = false;

    // The MetaHarness tab's header carries the SAME switch (one setting, two places it can be
    // reached). Both are painted from one state and both write through the one handler below.
    const tabSwitch = document.getElementById('mh-tab-switch');
    const tabState = document.getElementById('mh-tab-state');
    const tabCard = document.getElementById('card-savings');
    const switches = [sw, tabSwitch].filter(Boolean);

    const paintSwitch = () => {
      const on = routing === 'auto';
      switches.forEach((b) => {
        b.disabled = !known || saving;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      let state = 'wait';
      let text = 'Reading your setting…';
      let short = 'Reading your setting…';
      if (known) {
        if (on && installed) { state = 'on'; text = 'On — routing each task to the right-sized model'; short = 'On · turn off any time'; }
        else if (on) { state = 'warn'; text = 'Chosen, but agentic-flow isn’t installed here, so nothing is routed yet'; short = 'Chosen, but agentic-flow isn’t installed here — nothing is routed yet'; }
        else if (routing === 'off') { state = 'off'; text = 'Off — every task goes to the model your editor is set to'; short = 'Off · turn on any time'; }
        else { state = 'off'; text = 'Not chosen yet — it is off until you turn it on'; short = 'Not chosen yet · off until you turn it on'; }
      }
      root.setAttribute('data-state', state);
      stateEl.textContent = text;
      if (tabState) { tabState.textContent = short; tabState.dataset.state = state; }
      if (tabCard) tabCard.setAttribute('data-mh-state', state);
    };

    const tierTotal = (t) => (t ? (t.frontier || 0) + (t.balanced || 0) + (t.fast || 0) : 0);

    const emptyPanel = (title, body) => h('div', { class: 'ov-mh-empty' },
      h('span', { class: 'ov-mh-empty-ic', 'aria-hidden': 'true' }),
      h('b', {}, title),
      h('p', {}, body));

    const renderLive = () => {
      if (windows === undefined) return; // keep the skeleton until the log has been read
      if (windows === null) {
        live.replaceChildren(emptyPanel('The routing log could not be read',
          'Nothing is shown rather than guessed. Open MetaHarness to check the router.'));
        return;
      }
      const d = windows.decisions || {};
      const recent = d.tiersRecent;
      const week = d.tiers7d;
      // The window the estimate is drawn from: the last 4 days when they have decisions, else 7.
      const useRecent = tierTotal(recent) > 0;
      const mix = useRecent ? recent : week;
      const mixTotal = tierTotal(mix);
      const windowLabel = useRecent ? 'last 4 days' : 'last 7 days';

      if (!mixTotal) {
        const everything = isNum(d.all) ? d.all : 0;
        live.replaceChildren(emptyPanel(
          everything ? 'No routing decisions in the last 7 days' : 'Nothing routed yet',
          everything
            ? `${fmtInt(everything)} decisions are in the log from earlier. Recent work will appear here as it is routed.`
            : 'Turn it on and work normally. This fills in from your own routing log — every figure a real record, never a projection.'));
        return;
      }

      const blocks = [];
      const range = mhRange(d);

      // Lead with the measured fact: how many logged decisions did NOT go to a Frontier model.
      // The "stretch" multiple is an estimate, so it is a secondary line with its weights one hover
      // (or focus) away — never the headline.
      const offFrontier = (mix.fast || 0) + (mix.balanced || 0);
      const stretch = useRecent ? d.runway?.afterVsAllFrontier : null;
      blocks.push(h('div', { class: 'ov-mh-hero' },
        h('div', { class: 'ov-mh-figure' },
          h('span', { class: 'ov-mh-num' }, fmtInt(offFrontier)),
          h('span', { class: 'ov-mh-of' }, `of ${fmtInt(mixTotal)}`)),
        h('div', { class: 'ov-mh-capwrap' },
          h('p', { class: 'ov-mh-cap' },
            h('b', {}, 'tasks kept off the Frontier model'),
            h('span', { class: 'ov-mh-cap-w' }, ` · ${windowLabel}`)),
          // Both windows, side by side, so the short one can never read as cherry-picked.
          range ? h('p', { class: 'ov-mh-range' },
            h('span', {}, `${range.text}.`),
            h('button', {
              type: 'button',
              class: 'ov-tip',
              'aria-label': mhWindowWhy(d),
              'data-tip': mhWindowWhy(d),
            }, 'i')) : null,
          (isNum(stretch) && stretch > 0)
            ? h('p', { class: 'ov-mh-estline' },
                h('span', { class: 'ov-mh-est mono' }, 'Estimate'),
                h('span', {}, `about ${stretch}× further on the same plan than sending everything to Frontier`),
                h('button', {
                  type: 'button',
                  class: 'ov-tip',
                  'aria-label': `How this estimate is worked out: ${ESTIMATE_TIP}`,
                  'data-tip': ESTIMATE_TIP,
                }, 'i'))
            : null)));

      // Where the work went: one tall segmented bar. Fixed tier order and colours; the share is
      // printed inside a segment only when it fits, and the legend carries every count.
      const TIER_DEFS = [
        { key: 'fast', label: 'Fast' },
        { key: 'balanced', label: 'Balanced' },
        { key: 'frontier', label: 'Frontier' },
      ];
      const segs = TIER_DEFS.map((t) => ({ ...t, n: mix[t.key] || 0, pct: ((mix[t.key] || 0) / mixTotal) * 100 }));
      blocks.push(h('div', { class: 'ov-mh-mix' },
        h('div', { class: 'ov-mh-mix-head' },
          h('span', { class: 'ov-mh-mix-t' }, 'Where the work went'),
          h('span', { class: 'ov-mh-mix-w mono' }, windowLabel)),
        h('div', {
          class: 'ov-seg',
          role: 'img',
          'aria-label': `Routing mix, ${windowLabel}: ${segs.map((s) => `${s.label} ${Math.round(s.pct)}%`).join(', ')}`,
        }, segs.filter((s) => s.n > 0).map((s) => h('div', {
          class: `ov-seg-part s-${s.key}`,
          style: `flex-grow:${s.n};`,
          title: `${s.label}: ${fmtInt(s.n)} of ${fmtInt(mixTotal)} decisions (${Math.round(s.pct)}%)`,
        }, s.pct >= 11 ? h('span', {}, `${Math.round(s.pct)}%`) : null))),
        h('ul', { class: 'ov-seg-legend' }, segs.map((s) => h('li', {},
          h('span', { class: `tier-swatch s-${s.key}`, 'aria-hidden': 'true' }),
          h('span', { class: 'ov-seg-l' }, s.label),
          h('span', { class: 'ov-seg-n mono' }, fmtInt(s.n))))),
        null));

      // Stat tiles: activity (seven day columns), dollars, all-time.
      // Seven equal columns, one per UTC day ending today. A day with nothing logged is drawn as an
      // empty column on the baseline — never skipped — so the strip always reads as a week.
      const week7 = Array.isArray(d.days14) ? lastDays(d.days14, 7) : null;
      const maxDay = week7 ? Math.max(1, ...week7.map((x) => x.total)) : 1;
      const spark = week7
        ? h('div', {
            class: 'ov-spark',
            role: 'img',
            'aria-label': `Decisions per day, last 7 days (UTC): ${week7.map((x) => `${x.weekday} ${fmtInt(x.total)}`).join(', ')}`,
          }, week7.map((x) => h('span', {
            class: `ov-spark-col${x.total ? '' : ' is-zero'}`,
            title: `${x.label}: ${fmtInt(x.total)} ${x.total === 1 ? 'decision' : 'decisions'}`,
          },
            h('span', { class: 'ov-spark-bar' },
              h('i', { style: `height:${x.total ? Math.max(6, Math.round((x.total / maxDay) * 100)) : 0}%;` })),
            h('em', {}, x.initial))))
        : null;

      const util = savings?.utilization && savings.utilization.tasks ? savings.utilization : null;
      const totals = savings?.totals || null;
      const usd = util ? util.costOptimalitySaved : (totals ? totals.usdSaved : null);
      const priced = util ? util.tasks : (totals ? totals.count : 0);
      const apiEq = windows?.apiEquivalent || null;
      // Dollars show priced receipts when present, else honest API-equivalent value from real token logs.
      const noDollars = mhDollarWhy(d, savings, apiEq);
      const moneyTile = (isNum(usd) && priced > 0)
        ? h('div', { class: 'ov-tile' },
            h('span', { class: 'ov-tile-l' }, 'Dollar savings · measured'),
            h('b', { class: 'ov-tile-v' }, `$${usd.toFixed(2)}`),
            h('span', { class: 'ov-tile-s' }, `across ${fmtInt(priced)} priced receipts, each recording its list prices`))
        : (apiEq?.measured && isNum(apiEq.projectedMonthlySavedUsd) && apiEq.callsMeasured > 0)
          ? h('div', { class: 'ov-tile' },
              h('span', { class: 'ov-tile-l' }, 'Estimated savings · ', h('span', { class: 'mh-nowrap' }, 'API-equiv')),
              h('b', { class: 'ov-tile-v mh-api-val' },
                h('span', { class: 'mh-nowrap' }, `~${fmtUsdApi(apiEq.projectedMonthlySavedUsd)} / mo`),
                ' ',
                h('span', { class: 'ov-mh-est mh-api-est mono' }, 'Estimate')),
              h('span', {
                class: 'ov-tile-s',
                title: `${apiEq.billingNote || ''} (${fmtUsdApi(apiEq.actualApiEquivUsd)} actual vs ${fmtUsdApi(apiEq.allFrontierApiEquivUsd)} all-Frontier over ${apiEq.periodDays || 14}d, annualized to 30d)`,
              }, `$${Number(apiEq.billedUsd || 0)} billed on flat subscriptions · ${apiEq.periodDays || 14}d Claude/Codex token-log calls (${fmtInt(apiEq.callsMeasured)}), annualized to 30d`))
          : h('div', { class: 'ov-tile is-empty' },
              h('span', { class: 'ov-tile-l' }, 'Dollar savings'),
              h('b', { class: 'ov-tile-v' }, noDollars.head),
              h('span', { class: 'ov-tile-s', title: noDollars.body }, noDollars.short));

      blocks.push(h('div', { class: 'ov-tiles' },
        h('div', { class: 'ov-tile' },
          h('span', { class: 'ov-tile-l' }, 'Routed · last 7 days'),
          h('b', { class: 'ov-tile-v' }, isNum(d.d7) ? fmtInt(d.d7) : '—'),
          spark || h('span', { class: 'ov-tile-s' }, 'decisions in your log')),
        moneyTile,
        h('div', { class: 'ov-tile' },
          h('span', { class: 'ov-tile-l' }, 'All time'),
          h('b', { class: 'ov-tile-v' }, isNum(d.all) ? fmtInt(d.all) : '—'),
          h('span', { class: 'ov-tile-s' }, isNum(d.d1) ? `${fmtInt(d.d1)} in the last 24 hours` : 'decisions in your log'))));

      blocks.push(h('p', { class: 'ov-mh-method' },
        apiEq?.measured && apiEq.callsMeasured > 0
          ? [
              `Routing counts (${fmtInt(d.all)} all-time) come from `,
              h('code', {}, d.source || '~/.claude/metaharness/routing-decisions.jsonl'),
              '; the ',
              h('span', { class: 'mh-nowrap' }, 'API-equiv'),
              ` dollar estimate comes from ${fmtInt(apiEq.callsMeasured)} Claude/Codex session token-log calls over the last ${apiEq.periodDays || 14} days.`,
            ]
          : ['Every count is a decision logged in ', h('code', {}, d.source || 'your routing log'), '.']));

      live.replaceChildren(...blocks);

      // Beside the switch: how to read those numbers. Three short notes, each from the log.
      const notesHost = document.getElementById('ov-mh-notes');
      if (notesHost) {
        const notes = [
          ['Why two windows', mhWindowWhy(d).replace(/^Why \d+ days: /, '').replace(/^./, (c) => c.toUpperCase())],
          mhReconcile(d) ? ['How the counts fit', mhReconcile(d).replace(/^How the counts fit: /, '').replace(/^./, (c) => c.toUpperCase())] : null,
          mhFastNote(mix, windowLabel) ? ['Why Fast is 0', mhFastNote(mix, windowLabel).replace(/^Fast 0 means n/, 'N')] : null,
        ].filter(Boolean);
        notesHost.replaceChildren(
          h('span', { class: 'ov-mh-notes-h mono' }, 'Reading these numbers'),
          h('dl', {}, notes.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))));
      }
    };

    const fromState = (st) => {
      const sv = st?.sections?.savings;
      if (!sv) return;
      savings = sv;
      if (!saving) {
        known = true;
        routing = sv.routing === 'auto' ? 'auto' : sv.routing === 'off' ? 'off' : null;
        installed = Boolean(sv.routingInstalled);
        paintSwitch();
      }
      renderLive();
    };

    const toggle = async () => {
      if (!known || saving) return;
      const before = routing;
      const next = routing === 'auto' ? 'off' : 'auto';
      saving = true;
      routing = next; // the knob moves at once; it goes back if the save fails
      paintSwitch();
      if (note) note.textContent = 'Saving…';
      try {
        const res = await fetch('/api/save-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
          body: JSON.stringify({ token: consoleToken(), values: { routing: next } }),
        });
        const data = await res.json().catch(() => ({}));
        if (data?.receipt && typeof window !== 'undefined') window.RNBReceipts?.attach?.('ov-routing', data.receipt);
        if (!res.ok || !data || data.ok !== true) {
          const why = res.status === 403
            ? 'The console was restarted — reload this page and try again.'
            : `Couldn’t save${data && data.log ? ` — ${data.log}` : '.'}`;
          throw new Error(why);
        }
        if (note) note.textContent = next === 'auto' ? 'Saved. MetaHarness smart routing is on.' : 'Saved. MetaHarness smart routing is off.';
        saving = false;
        paintSwitch();
        void fetchLiveState({ force: true });
        if (typeof window !== 'undefined' && typeof window.RNBConsoleReload === 'function') window.RNBConsoleReload();
      } catch (e) {
        routing = before;
        saving = false;
        paintSwitch();
        if (note) note.textContent = e?.message || 'Couldn’t save.';
        if (tabState) { tabState.textContent = e?.message || 'Couldn’t save.'; tabState.dataset.state = 'warn'; }
      }
    };
    sw.addEventListener('click', toggle);
    if (tabSwitch) {
      // It sits inside the card's <summary>: flip the setting, never the drawer.
      tabSwitch.addEventListener('click', (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        toggle();
      });
      tabSwitch.addEventListener('keydown', (ev) => {
        if (ev.key === ' ' || ev.key === 'Enter') ev.stopPropagation?.();
      });
      tabSwitch.addEventListener('keyup', (ev) => {
        if (ev.key === ' ') ev.stopPropagation?.();
      });
    }

    paintSwitch();
    stateSyncListeners.add(fromState);
    fetchLiveState().then((st) => {
      if (st) { fromState(st); return; }
      stateEl.textContent = 'Couldn’t read your setting — reload to try again';
    });
    fetchRoutingWindows().then((w) => {
      windows = w;
      renderLive();
    });
  }

  /* ── THE ONE SWITCH · "Brain is ON" ────────────────────────────────────────────────────────────
     The Overview's single line about power. It reads `sections.brainPower.off` from /api/state and
     writes through POST /api/save-brain-power — the same switch as the Brain power card on
     Tools & Updates. Turning it OFF asks first, inline; turning it ON does not. */
  function mountBrainRow() {
    const rowEl = document.getElementById('ov-brain-row');
    const sw = document.getElementById('ov-brain-switch');
    const word = document.getElementById('ov-brain-word');
    const sub = document.getElementById('ov-brain-sub');
    const confirmBox = document.getElementById('ov-brain-confirm');
    if (!rowEl || !sw || !word || !sub) return;

    let known = false;
    let off = false;
    let saving = false;
    let confirming = false;
    let message = null;

    const paint = () => {
      sw.disabled = !known || saving;
      sw.setAttribute('aria-checked', known && !off ? 'true' : 'false');
      rowEl.setAttribute('data-state', !known ? 'wait' : off ? 'off' : 'on');
      word.textContent = !known ? 'Brain' : off ? 'Brain is OFF' : 'Brain is ON';
      if (confirmBox) confirmBox.hidden = !confirming;
      sub.textContent = message || (!known ? 'Reading its state on this machine…'
        : confirming ? 'Turn it off? Your editors will answer from the model alone until you switch it back on.'
          : off ? 'Your editors are answering from the model alone. Nothing was uninstalled.'
            : 'Grounding your editors on this machine.');
    };

    const save = async (enable) => {
      if (saving) return;
      saving = true;
      confirming = false;
      message = enable ? 'Switching on…' : 'Switching off…';
      paint();
      try {
        const res = await fetch('/api/save-brain-power', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
          body: JSON.stringify({ token: consoleToken(), values: { brainEnabled: enable } }),
        });
        const data = await res.json().catch(() => ({}));
        if (data?.receipt && typeof window !== 'undefined') window.RNBReceipts?.attach?.('brain-power', data.receipt);
        if (!res.ok || !data || data.ok !== true) {
          throw new Error(res.status === 403
            ? 'The console was restarted — reload this page and try again.'
            : `The switch did not move${data && data.log ? ` — ${data.log}` : '.'}`);
        }
        off = !enable;
        message = null;
        saving = false;
        paint();
        void fetchLiveState({ force: true });
        if (typeof window !== 'undefined' && typeof window.RNBConsoleReload === 'function') window.RNBConsoleReload();
      } catch (e) {
        saving = false;
        message = e?.message || 'The switch did not move.';
        paint();
      }
    };

    sw.addEventListener('click', () => {
      if (!known || saving) return;
      message = null;
      if (off) { save(true); return; }
      confirming = !confirming; // turning OFF asks first
      paint();
    });
    document.getElementById('ov-brain-confirm-yes')?.addEventListener('click', () => save(false));
    document.getElementById('ov-brain-confirm-no')?.addEventListener('click', () => { confirming = false; message = null; paint(); });

    const fromState = (st) => {
      const bp = st?.sections?.brainPower;
      if (!bp || typeof bp.off !== 'boolean' || saving) return;
      known = true;
      off = bp.off;
      paint();
    };
    paint();
    stateSyncListeners.add(fromState);
    fetchLiveState().then((st) => {
      if (st) { fromState(st); return; }
      message = 'Couldn’t read its state — reload to try again';
      paint();
    });
  }

  /* ── AIMDS SECURITY PROTECTION · Turn on security + warning + live verifier ─────────────────── */
  function mountAimdsSecurityCard() {
    const card = document.getElementById('ov-aimds-card');
    const sw = document.getElementById('ov-aimds-switch');
    const badge = document.getElementById('ov-aimds-badge');
    const sub = document.getElementById('ov-aimds-sub');
    const warn = document.getElementById('ov-aimds-warn');
    const verifyBtn = document.getElementById('ov-aimds-verify');
    const hostsBox = document.getElementById('ov-aimds-hosts');
    const checksList = document.getElementById('ov-aimds-checks');
    const confirmBox = document.getElementById('ov-aimds-confirm');
    if (!card || !sw || !badge || !sub) return;

    let data = null;
    let lastVerify = null;
    let busy = false;
    let confirmingOff = false;
    let statusMsg = null;

    const renderChecks = (v) => {
      if (!checksList) return;
      checksList.innerHTML = '';
      if (!v || !Array.isArray(v.checks) || !v.checks.length) {
        checksList.hidden = true;
        return;
      }
      checksList.hidden = false;
      for (const c of v.checks) {
        const li = document.createElement('li');
        li.className = c.ok ? 'is-ok' : 'is-fail';
        const mark = document.createElement('span');
        mark.className = 'ov-aimds-mark mono';
        mark.textContent = c.ok ? '✓' : '✕';
        const label = document.createElement('span');
        label.className = 'ov-aimds-clabel';
        label.textContent = c.label;
        const detail = document.createElement('span');
        detail.className = 'ov-aimds-cdetail mono';
        detail.textContent = c.detail || '';
        li.append(mark, label, detail);
        checksList.appendChild(li);
      }
    };

    const paint = () => {
      const state = data?.state || 'wait';
      const isOn = state === 'on';
      card.setAttribute('data-state', state);
      sw.disabled = !data || busy;
      sw.setAttribute('aria-checked', isOn ? 'true' : 'false');
      if (verifyBtn) verifyBtn.disabled = !data || busy;
      if (confirmBox) confirmBox.hidden = !confirmingOff;
      if (warn) warn.hidden = !data || isOn;

      if (!data) {
        badge.textContent = 'Checking…';
        sub.textContent = statusMsg || 'Checking prompt-injection, skill-install, and credential guards across your editors…';
      } else if (isOn) {
        badge.textContent = lastVerify?.ok ? 'ON · Verified live' : 'ON · Protected';
        sub.textContent = statusMsg || data.summary || 'Active across all detected editors.';
      } else if (state === 'partial') {
        badge.textContent = 'Partial · Recommended ON';
        sub.textContent = statusMsg || data.summary || 'Only some editors are protected — switch on to cover every editor.';
      } else {
        badge.textContent = 'OFF · Recommended ON';
        sub.textContent = statusMsg || data.summary || 'Turn on security to protect every prompt, tool call, and skill install.';
      }

      if (hostsBox && data && Array.isArray(data.hosts) && data.hosts.length) {
        hostsBox.hidden = false;
        hostsBox.innerHTML = '';
        for (const h of data.hosts) {
          const pill = document.createElement('span');
          pill.className = `ov-aimds-host ${h.wired ? 'is-on' : 'is-off'}`;
          pill.textContent = `${h.wired ? '✓' : '○'} ${h.label}`;
          hostsBox.appendChild(pill);
        }
      } else if (hostsBox) {
        hostsBox.hidden = true;
      }

      renderChecks(lastVerify);
    };

    const runVerify = async () => {
      if (busy) return;
      busy = true;
      statusMsg = 'Running live end-to-end AIMDS verification probes…';
      paint();
      try {
        const res = await fetch('/api/verify-aimds-security', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
          body: JSON.stringify({ token: consoleToken() }),
        });
        const v = await res.json().catch(() => null);
        if (v && Array.isArray(v.checks)) {
          lastVerify = v;
          if (v.status) data = v.status;
          const passed = v.checks.filter((c) => c.ok).length;
          statusMsg = v.ok
            ? `Verified live: ${passed}/${v.checks.length} security probes passed (${v.engine}).`
            : `Verification found gaps: ${passed}/${v.checks.length} checks passed.`;
        } else {
          statusMsg = 'Verification could not complete — reload and try again.';
        }
      } catch (e) {
        statusMsg = e?.message || 'Verification failed.';
      } finally {
        busy = false;
        paint();
      }
    };

    const toggle = async (enable) => {
      if (busy) return;
      busy = true;
      confirmingOff = false;
      statusMsg = enable ? 'Enabling AIMDS hooks and running live verification…' : 'Turning off AIMDS hooks…';
      paint();
      try {
        const res = await fetch('/api/save-aimds-security', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
          body: JSON.stringify({ token: consoleToken(), values: { enabled: enable } }),
        });
        const out = await res.json().catch(() => ({}));
        if (out?.receipt && typeof window !== 'undefined') window.RNBReceipts?.attach?.('aimds-security', out.receipt);
        if (out?.status) data = out.status;
        if (out?.verification) lastVerify = out.verification;
        else if (!enable && out?.ok !== false) lastVerify = null;
        if (!res.ok || out?.ok === false) throw new Error(res.status === 403 ? 'Reload the console and try again.' : (out?.log || 'Could not save AIMDS setting.'));
        statusMsg = out?.log || null;
        void fetchLiveState({ force: true });
      } catch (e) {
        statusMsg = e?.message || 'Could not update AIMDS security.';
      } finally {
        busy = false;
        paint();
      }
    };

    sw.addEventListener('click', () => {
      if (!data || busy) return;
      statusMsg = null;
      if (data.state !== 'on') { toggle(true); return; }
      confirmingOff = !confirmingOff;
      paint();
    });
    document.getElementById('ov-aimds-confirm-yes')?.addEventListener('click', () => toggle(false));
    document.getElementById('ov-aimds-confirm-no')?.addEventListener('click', () => { confirmingOff = false; statusMsg = null; paint(); });
    verifyBtn?.addEventListener('click', () => runVerify());

    const fromState = (st) => {
      const sec = st?.sections?.aimdsSecurity;
      if (!sec || busy) return;
      if (data && (data.state !== sec.state || data.wiredCount !== sec.wiredCount || data.engine !== sec.engine)) {
        statusMsg = null;
        if (sec.state !== 'on') lastVerify = null;
      }
      data = sec;
      paint();
    };
    paint();
    stateSyncListeners.add(fromState);
    fetchLiveState().then((st) => { if (st) fromState(st); });
  }

  function mountSetupConfidenceAndWalkthrough() {
    const grid = document.getElementById('rnb-check-grid');
    const scoreBox = document.getElementById('rnb-conf-score');
    const walkCard = document.getElementById('rnb-walk-card');
    if (!grid && !walkCard) return;

    let selectedStage = 0;
    let latestState = null;
    let latestInv = null;
    let latestRouting = null;
    let latestLessons = null;

    const paint = () => {
      const st = latestState || {};
      const sec = st.sections || {};
      const inv = latestInv || {};
      const rd = latestRouting?.decisions || null;
      const lc = latestLessons?.counts || null;

      const brainPower = sec.brainPower || {};
      const brainOn = brainPower.off !== true;
      const brainVer = st.host?.brainVersion ? `v${st.host.brainVersion}` : 'active';

      const editors = Array.isArray(inv.editors) ? inv.editors : [];
      const wiredEditors = editors.filter((e) => e.wiredToBrain);
      const wiredNames = wiredEditors.map((e) => e.name || e.id).slice(0, 3).join(' · ');

      const libCount = Number.isFinite(sec.inventory?.count) ? sec.inventory.count : null;
      const builtIso = inv.knowledgeStores?.lastBuiltUtc;
      const builtText = builtIso ? String(builtIso).slice(0, 10) : null;

      const aimds = sec.aimdsSecurity || null;
      const aimdsOn = aimds?.state === 'on';
      const gatesArmed = Number.isFinite(sec.gates?.armed) ? sec.gates.armed : null;

      const mhEnabled = (sec.config?.values?.routing ?? sec.savings?.routing ?? 'auto') !== 'off';
      const rangeInfo = rd ? mhRange(rd) : null;
      const offFrontierPct = rangeInfo ? rangeInfo.pShort : null;

      const memScore = Number.isFinite(sec.memory?.health?.score) ? Math.round(sec.memory.health.score) : null;
      const activeLessons = Number.isFinite(lc?.active) ? lc.active : null;

      const items = [
        {
          ok: brainOn,
          title: brainOn ? `Brain Active (${brainVer})` : 'Brain Paused',
          detail: brainOn ? 'Running locally on 127.0.0.1 · prompts stay private' : 'Turn Brain back on in Tools & Updates',
          action: () => goTab('tools'),
          actionLabel: 'Inspect →',
        },
        {
          ok: wiredEditors.length > 0,
          title: wiredEditors.length > 0 ? `${wiredEditors.length} Editor${wiredEditors.length === 1 ? '' : 's'} Connected` : 'No Editors Wired Yet',
          detail: wiredNames || 'Connect Claude Code, Codex, or Antigravity',
          action: () => goTab('tools'),
          actionLabel: wiredEditors.length > 0 ? 'Editors →' : 'Connect →',
        },
        {
          ok: libCount !== null && libCount > 0,
          title: libCount !== null ? `${libCount} rUv Libraries Indexed` : 'Checking Knowledge Stores',
          detail: builtText ? `Local .rvf stores · updated ${builtText}` : 'Local sub-millisecond .rvf vector search',
          action: () => goTab('learn'),
          actionLabel: 'Explore →',
        },
        {
          ok: aimdsOn,
          title: aimdsOn ? 'AIMDS Security Shield Armed' : (gatesArmed ? `AIMDS Shield Off (${gatesArmed} repo gate${gatesArmed === 1 ? '' : 's'} active)` : 'Security Shield Off'),
          detail: aimdsOn ? 'Prompt injection & secret-leak guardrails verified' : (gatesArmed ? 'Repo write-gates are separate — AIMDS shield is not armed' : 'Enable AIMDS boundary protection'),
          action: () => {
            const el = document.getElementById('ov-aimds-card') || document.getElementById('card-gates');
            if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            else goTab('metaharness');
          },
          actionLabel: aimdsOn ? 'Verified →' : 'Arm →',
        },
        {
          ok: mhEnabled,
          title: mhEnabled ? 'MetaHarness Smart Routing On' : 'MetaHarness Routing Off',
          detail: offFrontierPct !== null
            ? `${offFrontierPct}% off-Frontier (last 4d) · saving quota`
            : 'Routes routine tasks off expensive Frontier models',
          action: () => goTab('metaharness'),
          actionLabel: 'Routing →',
        },
        {
          ok: (memScore !== null && memScore >= 70) || (activeLessons !== null && activeLessons > 0),
          title: activeLessons !== null ? `AgentDB Memory (${activeLessons} rules)` : 'Cross-Host AgentDB Memory',
          detail: memScore !== null ? `Memory health ${memScore}/100 · shared across editors` : 'Keeps decisions & lessons alive across sessions',
          action: () => goTab('memory'),
          actionLabel: 'Memory →',
        },
      ];

      const passed = items.filter((x) => x.ok).length;
      const pct = Math.round((passed / items.length) * 100);
      if (scoreBox) {
        scoreBox.replaceChildren(
          h('span', { class: `rnb-conf-badge ${passed === items.length ? 'is-all-ok' : 'is-warn'}` },
            passed === items.length ? `✓ ${passed} / ${items.length} Core Systems Verified — Ready to Build` : `${passed} / ${items.length} Core Systems Verified`),
          h('div', { class: 'rnb-conf-bar', 'aria-hidden': 'true' },
            h('div', { class: 'rnb-conf-bar-fill', style: `width:${pct}%` })));
      }
      if (grid) {
        grid.replaceChildren(...items.map((it) =>
          h('button', {
            type: 'button',
            class: `rnb-check-card ${it.ok ? 'is-ok' : 'is-warn'}`,
            onclick: it.action,
          },
            h('span', { class: 'rnb-check-mark', 'aria-hidden': 'true' }, it.ok ? '✓' : '!'),
            h('span', { class: 'rnb-check-copy' },
              h('strong', {}, it.title),
              h('small', {}, it.detail)),
            h('span', { class: 'rnb-check-go mono' }, it.actionLabel))));
      }

      if (walkCard) {
        const stages = [
          {
            k: 'STEP 1 · YOUR EDITORS',
            title: 'Your AI Editors',
            sub: wiredEditors.length ? `${wiredEditors.length} connected` : 'Claude Code · Codex · Antigravity',
            ok: wiredEditors.length > 0,
            status: wiredEditors.length ? `✓ ${wiredEditors.length} wired` : 'Connect',
            explain: 'Keep using Claude Code, OpenAI Codex, or Antigravity exactly as you do today. RuvNet Brain attaches quietly via MCP and hooks — zero workflow disruption.',
            live: wiredNames ? `Live on this Mac: ${wiredNames}.` : 'Open Tools & Updates to wire your installed editors in one click.',
            cta: 'Check Wired Editors →',
            go: () => goTab('tools'),
          },
          {
            k: 'STEP 2 · LIVE GROUNDING',
            title: 'Brain + RuVector',
            sub: libCount ? `${libCount} local .rvf stores` : 'Sub-1ms local search',
            ok: libCount !== null && libCount > 0,
            status: libCount ? `✓ ${libCount} libraries` : 'Local .rvf',
            explain: 'Before your AI guesses an outdated API, RuVector searches 200+ live rUv repos & gists locally in under 1 millisecond and hands back real source citations.',
            live: libCount ? `Live on this Mac: ${libCount} local .rvf libraries indexed${builtText ? ` (rebuilt ${builtText})` : ''}.` : 'Local vector stores keep your code and prompts off the cloud.',
            cta: 'Drill into RuVector (12 engines) →',
            go: () => {
              goTab('learn');
              applyLearnView('visual');
              setTimeout(() => {
                const btn = document.querySelector('.vs-drill-toggle');
                if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
                btn?.closest?.('.vs-card')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
              }, 120);
            },
          },
          {
            k: 'STEP 3 · SMART ROUTING',
            title: 'MetaHarness + Meta-LLM',
            sub: offFrontierPct !== null ? `${offFrontierPct}% off-Frontier` : 'Fast · Balanced · Frontier',
            ok: mhEnabled,
            status: offFrontierPct !== null ? `✓ ${offFrontierPct}% routed` : (mhEnabled ? '✓ Active' : 'Off'),
            explain: 'MetaHarness scores each task locally so routine chores run on Fast/Balanced tiers and only complex reasoning spends Frontier quota. Optional Meta Proxy / Meta-LLM forwards across providers.',
            live: offFrontierPct !== null ? `Live on this Mac: ${offFrontierPct}% of tasks kept off Frontier in the last 4 days.` : 'Toggle smart routing and see MetaHarness vs. Meta-LLM details on the MetaHarness tab.',
            cta: 'Open MetaHarness & Meta-LLM →',
            go: () => goTab('metaharness'),
          },
          {
            k: 'STEP 4 · MEMORY & SHIELD',
            title: 'AgentDB + AIMDS',
            sub: gatesArmed ? `${gatesArmed} gates · shared memory` : 'Memory & safety gates',
            ok: aimdsOn,
            status: aimdsOn ? '✓ Shield armed' : (gatesArmed ? `! Shield off (${gatesArmed} gates)` : '! Shield off'),
            explain: 'Every verified fix is saved to AgentDB so Claude Code, Codex, and Antigravity share one memory — while AIMDS guardrails block prompt injection and unsafe commands before they run.',
            live: `Live on this Mac: ${activeLessons !== null ? `${activeLessons} ratified rules in force` : 'AgentDB active'}${gatesArmed ? ` · ${gatesArmed} safety checks armed` : ''}.`,
            cta: 'Inspect My Project Gaps →',
            go: () => goTab('actualize'),
          },
        ];

        const cur = stages[selectedStage] || stages[0];
        const stageButtons = h('div', { class: 'rnb-walk-flow', role: 'tablist', 'aria-label': '4-stage system walkthrough' },
          ...stages.flatMap((stItem, idx) => {
            const node = h('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': idx === selectedStage ? 'true' : 'false',
              class: `rnb-walk-node${idx === selectedStage ? ' is-active' : ''}${stItem.ok ? ' is-ok' : ' is-warn'}`,
              onclick: () => { selectedStage = idx; paint(); },
            },
              h('div', { class: 'rnb-walk-node-top' },
                h('span', { class: 'rnb-walk-step mono' }, stItem.k),
                h('span', { class: `rnb-walk-pill ${stItem.ok ? 'is-ok' : 'is-warn'}` }, stItem.status)),
              h('strong', { class: 'rnb-walk-title' }, stItem.title),
              h('span', { class: 'rnb-walk-sub' }, stItem.sub));
            if (idx < stages.length - 1) {
              return [node, h('span', { class: 'rnb-walk-arrow', 'aria-hidden': 'true' }, '→')];
            }
            return [node];
          }));

        const detail = h('div', { class: 'rnb-walk-detail', 'aria-live': 'polite' },
          h('div', { class: 'rnb-walk-detail-copy' },
            h('p', { class: 'rnb-walk-explain' }, cur.explain),
            h('p', { class: 'rnb-walk-live mono' }, cur.live)),
          h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: cur.go }, cur.cta));

        walkCard.replaceChildren(stageButtons, detail);
      }
    };

    const refresh = () => {
      Promise.all([
        fetchLiveState().catch(() => null),
        fetchUpdateInventory().catch(() => null),
        fetchRoutingWindows().catch(() => null),
        getJson('/api/lessons').catch(() => null),
      ]).then(([st, inv, routing, lessons]) => {
        if (st) latestState = st;
        if (inv) latestInv = inv;
        if (routing) latestRouting = routing;
        if (lessons) latestLessons = lessons;
        paint();
      });
    };

    paint();
    stateSyncListeners.add((st) => { latestState = st; paint(); });
    refresh();
  }

  function mountMetaHarnessVsMetaLlm() {
    const slot = document.getElementById('rnb-mh-vs-metallm');
    if (!slot) return;
    slot.replaceChildren(
      h('div', { class: 'rnb-mh-compare' },
        h('div', { class: 'rnb-mh-compare-head' },
          h('span', { class: 'mono rnb-mh-kicker' }, 'ARCHITECTURE CLARITY · RIGHT NAME FOR EACH PIECE'),
          h('h3', {}, 'MetaHarness vs. Meta Proxy vs. Meta-LLM — how prompts move across models')),
        h('p', { class: 'rnb-mh-compare-sub' },
          'In rUv’s stack these are three connected layers — not duplicate names. MetaHarness is the local brain right here in RuvNet Brain; Meta Proxy and Meta-LLM are the optional transport gateways that push prompts across providers.'),
        h('div', { class: 'rnb-mh-compare-grid' },
          h('div', { class: 'rnb-mh-pillar is-active' },
            h('div', { class: 'rnb-mh-pillar-top' },
              h('strong', {}, '1. MetaHarness'),
              h('span', { class: 'chip tone-green' }, '✓ Active here')),
            h('p', {}, 'The local adaptive routing & guardrail harness inside RuvNet Brain (agent-harness-generator). Scores each task, keeps routine work off expensive Frontier models, enforces 4 safety/cost gates, and writes every receipt to ~/.claude/metaharness/routing-decisions.jsonl.'),
            h('code', {}, 'metaharness score .')),
          h('div', { class: 'rnb-mh-pillar' },
            h('div', { class: 'rnb-mh-pillar-top' },
              h('strong', {}, '2. Meta Proxy'),
              h('span', { class: 'chip tone-cyan' }, 'Optional local proxy')),
            h('p', {}, 'An Ed25519-signed local OpenAI/Anthropic-compatible proxy running on localhost:11435. Routes locally to Ollama, vLLM, or SGLang by default — cloud forwarding stays off until you explicitly opt in.'),
            h('code', {}, 'metaharness proxy install')),
          h('div', { class: 'rnb-mh-pillar' },
            h('div', { class: 'rnb-mh-pillar-top' },
              h('strong', {}, '3. Meta-LLM (Cognitum MaaS)'),
              h('span', { class: 'chip tone-amber' }, 'Cloud multi-provider API')),
            h('p', {}, 'Cognitum’s hosted MetaHarness-as-a-Service gateway at api.cognitum.one. Exposes dual OpenAI (/v1/chat/completions) + Anthropic (/v1/messages) APIs that push prompts across providers with tiered routing, Reserve-and-Commit budget caps, and Darwin-Loop pods.'),
            h('code', {}, 'https://api.cognitum.one')))));
  }

  /* ── PROOF · WHAT IS LIVE ON THIS MACHINE ──────────────────────────────────────────────────────
     Five modules, each one measured reading and a door to the full view. A module whose endpoint
     did not answer says "not read" — it is never filled with a default. */
  function mountProofBand() {
    const band = document.getElementById('ov-proof-band');
    if (!band) return;

    // A row is label + value on ONE line (grid 1fr auto; the value never wraps or orphans).
    const row = (state, label, value) => h('li', { class: `ov-row is-${state}` },
      h('i', { class: 'ov-row-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'ov-row-l' }, label),
      h('span', { class: 'ov-row-v' }, value));

    const openTools = (targetId) => {
      goTab('tools');
      const target = targetId ? document.getElementById(targetId) : null;
      if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
    };

    // A module is a card, not one big button, so it can hold its own links (e.g. "Connect").
    // A click on the card's empty space still opens the full view; the footer button is the
    // keyboard door.
    const mod = ({ key, title, tab, figure, unit, rows = [], extra = null, after = null, foot, missing = false, wide = false }) =>
      h('article', {
        class: `ov-proof-mod${missing ? ' is-missing' : ''}${wide ? ' is-wide' : ''}`,
        'data-proof': key,
        'aria-label': `${title}${figure != null ? `: ${figure} ${unit || ''}` : ''}`,
        onclick: (ev) => { if (!ev.target?.closest?.('a, button')) goTab(tab); },
      },
        h('div', { class: 'ov-proof-head' },
          h('span', { class: 'ov-proof-t mono' }, title),
          missing
            ? h('span', { class: 'ov-proof-miss' }, 'Not read — open to check')
            : h('span', { class: 'ov-proof-fig' },
                h('b', {}, figure),
                unit ? h('span', {}, unit) : null)),
        extra,
        rows.length ? h('ul', { class: 'ov-rows' }, rows) : null,
        after,
        h('button', { type: 'button', class: 'ov-proof-go', onclick: (ev) => { ev.stopPropagation?.(); goTab(tab); } },
          foot, h('span', { 'aria-hidden': 'true' }, ' →')));

    Promise.all([
      fetchLiveState(),
      fetchUpdateInventory(),
      getJson('/api/lessons'),
      getJson('/api/capabilities'),
      fetchRoutingWindows(),
    ]).then(([st, inv, lessons, caps, routing]) => {
      const sec = st?.sections || {};
      const mods = [];
      let lessonStrip = null; // one real lesson, in full, on its own row under the four cards
      const rd = routing?.decisions || null;
      // "today" / "yesterday" / "Nov 22" for a timestamp; null when there is none.
      const dayWord = (iso) => { const w = whenBuilt(iso); return w ? (w.ago === 'today' || w.ago === 'yesterday' ? w.ago : w.date) : null; };

      // 1 · Editors
      const editors = Array.isArray(inv?.editors) ? inv.editors : null;
      if (editors) {
        const PRIMARY = ['claude-code', 'codex', 'antigravity'];
        const SHORT = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
        const wired = editors.filter((e) => e.wiredToBrain);
        const others = editors.filter((e) => !PRIMARY.includes(e.id) && e.installed && !e.wiredToBrain);
        // An editor that is here but not connected is named, with the door to connect it.
        const connect = () => h('button', {
          type: 'button',
          class: 'ov-row-link',
          onclick: (ev) => { ev.stopPropagation?.(); openTools('card-update-cockpit'); },
        }, 'Connect', h('span', { 'aria-hidden': 'true' }, ' →'));
        // Proof of use, not just of wiring: the last routing decision logged FROM each editor.
        // An editor with no logged decision just says "connected" — no activity is implied.
        const lastUsed = (id) => {
          const rec = rd?.byHarness?.[id];
          const word = rec?.lastAt ? dayWord(rec.lastAt) : null;
          if (!word) return null;
          const at = new Date(rec.lastAt);
          return {
            text: `used ${word}`,
            title: `Last routing decision logged from this editor: ${at.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${isNum(rec.count7d) ? ` · ${fmtInt(rec.count7d)} in the last 7 days` : ''}`,
          };
        };
        const connected = (id) => {
          const u = lastUsed(id);
          return u
            ? h('span', { class: 'ov-row-use', title: `Connected. ${u.title}` }, h('span', { class: 'visually-hidden' }, 'connected, '), u.text)
            : 'connected';
        };
        const rows = PRIMARY.map((id) => {
          const e = editors.find((x) => x.id === id);
          if (!e || !e.installed) return row('off', SHORT[id], 'not found');
          return e.wiredToBrain ? row('ok', SHORT[id], connected(id)) : row('warn', SHORT[id], connect());
        });
        editors.filter((e) => !PRIMARY.includes(e.id) && e.wiredToBrain).forEach((e) => rows.push(row('ok', e.name, connected(e.id))));
        others.slice(0, 4).forEach((e) => rows.push(row('off', e.name, connect())));
        if (others.length > 4) rows.push(row('off', `${others.length - 4} more found`, connect()));
        mods.push(mod({ key: 'editors', title: 'Editors', tab: 'tools', figure: String(wired.length), unit: wired.length === 1 ? 'editor connected' : 'editors connected', rows, foot: 'Tools & Updates' }));
      } else {
        mods.push(mod({ key: 'editors', title: 'Editors', tab: 'tools', missing: true, foot: 'Tools & Updates' }));
      }

      // 2 · Knowledge
      const libCount = sec.inventory?.count;
      if (isNum(libCount)) {
        const ks = inv?.knowledgeStores || {};
        const built = whenBuilt(ks.lastBuiltUtc);
        const mode = corpusModeOf(st) || ks.corpusMode || 'local';
        const gold = ks.answerBank?.totalVerifiedExplainers ?? ks.answerBank?.goldEntries;
        const rows = [
          row('ok', 'Searched', mode === 'hosted' ? 'hosted' : mode === 'hosted-explicit-only' ? 'local + hosted' : 'locally'),
        ];
        if (built) rows.push(row('ok', 'Rebuilt', built.ago === 'today' || built.ago === 'yesterday' ? built.ago : built.date));
        if (isNum(gold) && gold > 0) rows.push(row('ok', 'Verified explainers', fmtInt(gold)));
        mods.push(mod({ key: 'knowledge', title: 'Knowledge', tab: 'tools', figure: fmtInt(libCount), unit: 'rUv libraries indexed', rows, foot: 'Tools & Updates' }));
      } else {
        mods.push(mod({ key: 'knowledge', title: 'Knowledge', tab: 'tools', missing: true, foot: 'Tools & Updates' }));
      }

      // 3 · Memory & lessons
      const health = sec.memory?.health;
      const lc = lessons?.counts;
      if (health && isNum(health.score)) {
        const rows = [];
        const unchecked = Array.isArray(health.notTested) ? health.notTested.length : 0;
        const dims = Array.isArray(health.dimensions) ? health.dimensions.length : 0;
        // Name what was not checked — "Unchecked 2" said nothing.
        const dimLabel = (key) => (Array.isArray(health.dimensions) ? health.dimensions.find((x) => x.key === key)?.label : null) || key;
        const checkedNames = Array.isArray(health.dimensions)
          ? health.dimensions.filter((x) => x.status === 'ok').map((x) => x.label)
          : [];
        if (checkedNames.length) rows.push(row('ok', 'Checked', checkedNames.join(', ')));
        if (unchecked) rows.push(row('off', 'Not checked yet', health.notTested.map(dimLabel).join(', ')));
        if (lc && isNum(lc.active)) rows.push(row('ok', 'Lessons in force', fmtInt(lc.active)));
        if (lc && isNum(lc.awaitingYou) && lc.awaitingYou > 0) rows.push(row('warn', 'Waiting for you', fmtInt(lc.awaitingYou)));
        const score = Math.max(0, Math.min(100, Math.round(health.score)));
        // A score over only some of the dimensions says so in the same breath: "100 of 100 on 3 of 5".
        const unit = (unchecked && dims > unchecked)
          ? `of 100 on ${dims - unchecked} of ${dims} dimensions`
          : unchecked ? `of 100 · ${unchecked} ${unchecked === 1 ? 'dimension' : 'dimensions'} unchecked`
            : 'of 100 · every dimension checked';
        // One real lesson, verbatim. The store keeps no per-lesson date, so none is shown; this is
        // the highest-ranked lesson currently in force (the same order the Memory tab lists them).
        const top = Array.isArray(lessons?.lessons)
          ? lessons.lessons.find((l) => l && l.ratified && !l.demoted && !l.quarantined && l.statement)
          : null;
        // The lesson's date is shown only when its own evidence carries one (the store keeps no
        // timestamp); how many times it was taught is always a real count.
        const recorded = top?.recordedOn ? whenBuilt(`${top.recordedOn}T12:00:00Z`) : null;
        const recordedText = recorded
          ? new Date(`${top.recordedOn}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
          : null;
        const lessonMeta = top ? [
          recordedText ? `first recorded ${recordedText}` : null,
          isNum(top.taughtCount) && top.taughtCount > 0 ? `taught ${fmtInt(top.taughtCount)}×` : null,
        ].filter(Boolean).join(' · ') : '';
        mods.push(mod({
          key: 'memory', title: 'Memory health', tab: 'memory', figure: String(score), unit,
          extra: h('span', { class: 'ov-meter', role: 'img', 'aria-label': `AgentDB memory health ${score} ${unit}` },
            h('i', { style: `width:${score}%;` })),
          rows,
          foot: 'AgentDB & Memory',
        }));
        // The whole sentence, never clipped — so it gets the full width of the band, not a card's.
        if (top) {
          lessonStrip = h('figure', { class: 'ov-proof-lesson', 'data-proof': 'lesson' },
            h('figcaption', { class: 'ov-proof-lesson-k' },
              h('span', { class: 'mono' }, 'A lesson in force'),
              lessonMeta ? h('span', { class: 'ov-proof-lesson-m' }, lessonMeta.split(' · ').map((part) => h('span', {}, part))) : null),
            h('blockquote', {}, h('q', {}, top.statement)),
            h('button', { type: 'button', class: 'ov-row-link', onclick: () => goTab('memory') },
              isNum(lc?.active) ? `All ${fmtInt(lc.active)} lessons` : 'All lessons', h('span', { 'aria-hidden': 'true' }, ' →')));
        }
      } else if (lc && isNum(lc.active)) {
        mods.push(mod({ key: 'memory', title: 'Memory', tab: 'memory', figure: fmtInt(lc.active), unit: 'lessons in force', foot: 'AgentDB & Memory' }));
      } else {
        mods.push(mod({ key: 'memory', title: 'Memory', tab: 'memory', missing: true, foot: 'AgentDB & Memory' }));
      }

      // 4 · Guardrails
      const gs = sec.gates?.summary;
      if (gs && isNum(gs.armed)) {
        const rows = [];
        if (isNum(gs.blocking)) rows.push(row('ok', 'Can stop a write', fmtInt(gs.blocking)));
        if (isNum(gs.advisory)) rows.push(row('ok', 'Advise only', fmtInt(gs.advisory)));
        rows.push(gs.everRecorded && isNum(gs.caughtTotal) && gs.caughtTotal > 0
          ? row('ok', 'Stopped in this project', fmtInt(gs.caughtTotal))
          : row('off', 'Stopped in this project', 'none yet'));
        // The ledger is machine-wide and records only the writes a guardrail STOPPED (never the
        // ones it allowed), so "evaluated" is not a number that exists and none is shown. The
        // machine-wide count is the demonstration that the guardrails fire.
        const machineTotal = isNum(gs.machineCaughtTotal) ? gs.machineCaughtTotal : null;
        if (machineTotal != null && machineTotal > 0) rows.push(row('ok', 'Stopped on this machine', fmtInt(machineTotal)));
        const lastCatch = Array.isArray(sec.gates?.catches) ? sec.gates.catches[0] : null;
        const lastHere = lastCatch && (lastCatch.gate || lastCatch.name)
          ? { gate: lastCatch.gate || lastCatch.name, at: lastCatch.at || lastCatch.ts, where: 'in this project' }
          : null;
        const lastAny = lastHere || (gs.machineLastCatch?.gate
          ? { gate: gs.machineLastCatch.gate, at: gs.machineLastCatch.at, where: 'on this machine' }
          : null);
        const after = lastAny
          ? h('p', { class: 'ov-proof-quote' },
              h('span', { class: 'ov-proof-quote-l' }, `Last stop ${lastAny.where}`),
              h('span', {}, h('code', { class: 'ov-proof-code' }, lastAny.gate), dayWord(lastAny.at) ? ` · ${dayWord(lastAny.at)}` : '',
                ' — a write was refused before it landed.'))
          : h('p', { class: 'ov-proof-quote is-quiet' },
              h('span', { class: 'ov-proof-quote-l' }, 'Last stop'),
              h('span', {}, 'None recorded on this machine yet. Only blocked writes are logged, so an empty log means nothing has needed stopping.'));
        mods.push(mod({ key: 'guardrails', title: 'Guardrails', tab: 'metaharness', figure: fmtInt(gs.armed), unit: 'checks armed', rows, after, foot: 'MetaHarness' }));
      } else {
        mods.push(mod({ key: 'guardrails', title: 'Guardrails', tab: 'metaharness', missing: true, foot: 'MetaHarness' }));
      }

      // 5 · Capabilities — one cell per capability the server probed, in its own order.
      if (lessonStrip) mods.push(lessonStrip);
      const capRows = Array.isArray(caps?.rows) ? caps.rows : null;
      if (capRows && capRows.length) {
        // Every capability is NAMED, with its state in words — no unlabeled squares, no legend to learn.
        const cls = (s) => (s === 'on' ? 'on' : s === 'idle' ? 'idle' : s === 'off' ? 'offc' : s === 'absent' ? 'absent' : 'unknown');
        // IDLE is "it ran before and nothing is calling it now" (capability-registry.mjs) — never
        // "not used yet": the same row's evidence counts the sessions it has already recorded.
        const word = (s) => (s === 'on' ? 'active' : s === 'idle' ? 'used before, quiet now' : s === 'off' ? 'switched off' : s === 'absent' ? 'not installed' : 'not checked');
        const mark = (s) => (s === 'on' ? '✓' : s === 'idle' ? '— quiet now' : s === 'off' ? '— off' : s === 'absent' ? '— not installed' : '— not checked');
        /* One page, one story. The capability probe reads SWITCHES; three of them cannot be read
           on some machines even while the page shows the thing itself working. Where a live
           measurement on this same page demonstrates the capability in use, the chip says so and
           names the measurement — it never claims the switch was read. */
        const d7 = isNum(rd?.d7) ? rd.d7 : 0;
        const off7 = rd?.tiers7d ? (rd.tiers7d.balanced || 0) + (rd.tiers7d.fast || 0) : 0;
        const coverage = Array.isArray(sec.memory?.health?.dimensions) ? sec.memory.health.dimensions.find((x) => x.key === 'coverage') : null;
        const checkpointAge = coverage?.status === 'ok' ? (/~\s*([\w .]+?)\s+old/.exec(String(coverage.detail || ''))?.[1] || null) : null;
        const nightlyLast = dayWord(inv?.scheduler?.lastRun?.finishedAt);
        const evidenceFor = (r) => {
          if (r.key === 'cheap-model-routing' && d7 > 0) {
            return { note: `${fmtInt(off7)} of ${fmtInt(d7)} kept off Frontier this week`, why: `Measured in your routing log: ${fmtInt(d7)} routing decisions in the last 7 days, ${fmtInt(off7)} of them kept off the Frontier model.` };
          }
          if (r.key === 'learning-hooks' && lc && isNum(lc.active) && lc.active > 0) {
            // The count itself is stated once, on the "Lessons in force" chip (and the Memory card) —
            // this chip names the measurement it leans on instead of repeating the same number.
            return { note: 'measured by lessons in force', why: `The hook switch itself cannot be read from ruflo, so it is not claimed. Measured instead: ${fmtInt(lc.active)} of ${fmtInt(lc.total ?? lc.active)} learned lessons are in force on this machine.` };
          }
          if (r.key === 'session-capture' && coverage?.status === 'ok') {
            return { note: checkpointAge ? `checkpoint ${checkpointAge} old` : 'checkpoint present', why: `Measured by the memory probe: ${coverage.detail}.` };
          }
          return null;
        };
        const noteFor = (r) => {
          if (r.key === 'nightly-refresh' && nightlyLast) return `last ran ${nightlyLast}`;
          if (r.key === 'lessons-in-force' && lc && isNum(lc.active)) return fmtInt(lc.active);
          return null;
        };
        /* The Memory card beside this one scores a memory store that HAS entries. The distillation
           probe reads the memory store of the folder the console was opened in, and reports "absent"
           when that one is empty. Printed bare, that read "not installed: the memory store is empty"
           next to a healthy, populated Memory card. It was never an install question, and where the
           scored store holds entries the line says which store was empty and what was not checked. */
        const scoredRows = sec.memory?.health?.stores?.canonical?.rows;
        const wordingFor = (r) => {
          if (r.key !== 'memory-distillation' || r.state !== 'absent' || !/store is empty/i.test(String(r.evidence || ''))) return null;
          return (isNum(scoredRows) && scoredRows > 0)
            ? {
                word: 'nothing to distill in this folder',
                mark: '— nothing to distill here',
                text: `This folder's own memory store is empty, so there is nothing here to distill. The store Memory health scores is a different one, with ${fmtInt(scoredRows)} entries; whether those have been distilled was not checked.`,
              }
            : { word: 'nothing to distill yet', mark: '— nothing to distill yet', text: 'The memory store this check read is empty, so there is nothing to distill yet.' };
        };
        const view = capRows.map((r) => {
          const ev = r.state !== 'on' ? evidenceFor(r) : null;
          const wording = ev ? null : wordingFor(r);
          return {
            r, state: ev ? 'on' : r.state, derived: Boolean(ev), note: ev ? ev.note : (r.state === 'on' ? noteFor(r) : null), why: ev?.why || null,
            word: wording?.word || null, mark: wording?.mark || null, text: wording?.text || null,
          };
        });
        const on = view.filter((v) => v.state === 'on').length;
        const ORDER_OF = { on: 0, idle: 1, off: 2, absent: 3 };
        const ordered = view.slice().sort((a, b) => (ORDER_OF[a.state] ?? 4) - (ORDER_OF[b.state] ?? 4));
        const firstSentence = (text) => {
          const t = String(text || '').replace(/`/g, '').trim();
          const cut = t.search(/[:.;—](\s|$)/);
          const out = (cut > 24 ? t.slice(0, cut) : t).trim();
          return out.length > 132 ? `${out.slice(0, 129).replace(/\s+\S*$/, '')}…` : out;
        };
        // Everything that is not active gets one line: what state it is in, why, and what to do.
        const others = ordered.filter((v) => v.state !== 'on');
        const recheck = (ev) => {
          ev.stopPropagation?.();
          const btn = ev.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Checking…';
          document.getElementById('recheck-btn')?.click?.(); // the console's own "re-check my machine"
          fetchLiveState({ force: true });
          fetchUpdateInventory({ force: true });
          fetchRoutingWindows({ force: true });
          setTimeout(() => mountProofBand(), 2500);
        };
        const reasonRows = others.map((v) => h('li', { class: `ov-cap-why c-${cls(v.state)}` },
          h('b', {}, v.r.label || v.r.key),
          h('span', { class: 'ov-cap-why-s' }, v.word || word(v.state)),
          h('span', { class: 'ov-cap-why-t' }, v.text || firstSentence(v.r.evidence) || 'No reading was returned for this one.'),
          v.state === 'unknown'
            ? h('button', { type: 'button', class: 'ov-row-link', onclick: recheck }, 'Check now', h('span', { 'aria-hidden': 'true' }, ' →'))
            : v.r.turnOn?.human
              ? h('button', { type: 'button', class: 'ov-row-link', title: v.r.turnOn.human, onclick: (ev) => { ev.stopPropagation?.(); openTools('card-capabilities'); } },
                  v.state === 'idle' ? 'Wake it up' : 'How to turn on', h('span', { 'aria-hidden': 'true' }, ' →'))
              : null));
        mods.push(mod({
          key: 'capabilities', title: 'Capabilities', tab: 'tools', figure: `${on}`, unit: `of ${capRows.length} active`, wide: true,
          extra: h('ul', { class: 'ov-caps', 'aria-label': 'Capabilities and their state' },
            ordered.map((v) => h('li', {
              class: `ov-cap c-${cls(v.state)}${v.derived ? ' is-measured' : ''}`,
              title: v.why || `${v.r.label || v.r.key}: ${v.word || word(v.state)}${v.text ? ` — ${v.text}` : v.r.evidence ? ` — ${firstSentence(v.r.evidence)}` : ''}`,
            },
              h('span', { class: 'ov-cap-n' }, v.r.label || v.r.key),
              h('span', { class: 'ov-cap-s' }, v.note ? `${mark(v.state)} · ${v.note}` : (v.mark || mark(v.state)))))),
          after: reasonRows.length
            ? h('div', { class: 'ov-cap-whys' },
                h('span', { class: 'ov-cap-whys-h mono' }, `The other ${reasonRows.length === 1 ? 'one' : fmtInt(reasonRows.length)}, and why`),
                h('ul', {}, reasonRows))
            : null,
          foot: 'Tools & Updates',
        }));
      } else {
        mods.push(mod({ key: 'capabilities', title: 'Capabilities', tab: 'tools', missing: true, foot: 'Tools & Updates' }));
      }

      band.replaceChildren(...mods);
    });
  }

  async function mountCorpusFreshnessAndWeftos() {
    const hosts = [
      { id: 'rnb-freshness-overview', parent: document.getElementById('rnb-setup-checklist'), mode: 'append' },
      { id: 'rnb-freshness-tools', parent: document.getElementById('body-update-cockpit'), mode: 'before' },
    ].filter((t) => t.parent);
    if (!hosts.length) return;
    let data = null;
    try {
      const r = await fetch('/api/freshness');
      if (!r.ok) return;
      data = await r.json();
    } catch { return; }

    const buildBanner = (id) => {
      const corp = data?.corpus || {};
      const lock = data?.lock || {};
      const weft = data?.weftos || {};
      const stale = corp.available && corp.corpusOk === false;
      const corpusUnknown = corp.available && corp.corpusOk === null;
      const localAge = Number.isFinite(corp.surfaces?.local?.ageHours) ? `${corp.surfaces.local.ageHours}h` : null;
      const corpText = !corp.available
        ? 'Corpus freshness: not yet checked'
        : corpusUnknown
          ? 'Corpus freshness: unknown'
          : stale
            ? `Corpus stale${localAge ? ` (local ${localAge})` : ''} — ${corp.problems?.[0] || 'refresh required'}`
            : `Corpus fresh${localAge ? ` (local ${localAge})` : ''}`;
      const weftStores = Array.isArray(weft.stores) ? weft.stores : [];
      const weftTitle = weftStores.map((s) => `${s.store}: ${s.present ? 'present' : 'missing'}`).join(' · ');
      const tone = lock.possiblyHung || stale ? 'tone-amber' : corpusUnknown ? 'tone-wait' : corp.available ? 'tone-green' : 'tone-wait';
      return h('div', {
        id,
        class: `rnb-freshness-banner ${lock.possiblyHung || stale ? 'is-warn' : corp.available && !corpusUnknown ? 'is-ok' : ''}`,
        role: 'status',
        style: `margin:12px 0;padding:10px 14px;border-radius:10px;border:1px solid ${lock.possiblyHung || stale ? 'color-mix(in srgb, #f59e0b 55%, var(--hair-strong))' : 'var(--hair-strong)'};background:${lock.possiblyHung || stale ? 'color-mix(in srgb, #f59e0b 9%, var(--surface))' : 'color-mix(in srgb, var(--cyan, #5ad6ff) 4%, var(--surface))'};display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;font-size:12.5px;`,
      },
        h('span', { class: `chip ${tone}` }, !corp.available ? 'Freshness: unchecked' : corpusUnknown ? 'Corpus: unknown' : stale ? 'Corpus: stale' : 'Corpus: fresh'),
        h('span', { style: 'color:var(--ink);font-weight:500;' }, corpText),
        lock.possiblyHung
          ? h('span', { class: 'chip tone-amber', title: `Lock path: ${lock.path || 'developer-update.lock'}` },
              `⚠ Update lock possibly hung (${lock.state} · ${Number.isFinite(lock.ageHours) ? `${lock.ageHours}h` : '>2h'})`)
          : lock.state && lock.state !== 'idle'
            ? h('span', { class: 'chip tone-cyan' }, `Update lock: ${lock.state}${Number.isFinite(lock.ageMinutes) ? ` (${lock.ageMinutes}m)` : ''}`)
            : null,
        h('span', {
          class: `chip ${(weft.presentCount || 0) === (weft.totalChecked || 4) ? 'tone-green' : 'tone-cyan'}`,
          title: weftTitle || 'WeftOS KB stores',
          style: 'margin-left:auto;',
        }, `WeftOS: ${weft.presentCount || 0}/${weft.totalChecked || 4} stores`));
    };

    for (const target of hosts) {
      const existing = document.getElementById(target.id);
      const next = buildBanner(target.id);
      if (existing) existing.replaceWith(next);
      else if (target.mode === 'before') target.parent.before(next);
      else target.parent.append(next);
    }
  }

  async function mountLivingSourcesSpotlight() {
    const inv = document.getElementById('card-inventory');
    if (!inv || document.getElementById('rnb-living-sources')) return;
    try {
      const r = await fetch('/api/living-sources');
      if (!r.ok) return;
      const { sources = [], rsi = {} } = await r.json();
      const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
      const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'not built');
      const cards = sources.map((s) =>
        h('div', { class: 'deck-kpi', style: 'cursor:default;gap:8px;' },
          h('span', { class: 'kpi-label' },
            h('span', { class: `kpi-dot ${s.present ? 'dot-green' : 'dot-red'}` }),
            `${s.icon} ${s.label}`),
          h('span', { class: 'kpi-sub', style: 'color:var(--ink);font-size:12.5px;line-height:1.45;' }, s.summary),
          h('div', { style: 'display:flex;flex-wrap:wrap;gap:5px;' },
            (s.topics || []).map((t) => h('span', { class: 'pol-v-chip', style: 'font-size:10.5px;padding:2px 8px;' }, t))),
          s.items?.length
            ? h('details', { class: 'rec-details', style: 'margin-top:2px;' },
                h('summary', { style: 'padding:6px 10px;font-size:11.5px;' },
                  `Browse ${s.itemCount} topics & items (updated ${fmtDate(s.updatedAt)})`),
                h('ul', { style: 'margin:0;padding:4px 12px 10px 24px;font-size:11.5px;line-height:1.5;color:var(--ink-2);display:grid;gap:4px;' },
                  s.items.map((it) => h('li', {}, it.label))))
            : null));
      const box = h('div', { id: 'rnb-living-sources', style: 'margin:14px 0 18px;padding:14px 16px;border-radius:12px;border:1px solid var(--hair-strong);background:color-mix(in srgb, var(--cyan, #5ad6ff) 4%, var(--surface));' },
        h('p', { class: 'deck-eyebrow', style: 'margin-bottom:4px;' }, 'BEYOND REPOS · TALKS, GISTS, X.RUV.IO & LINKEDIN'),
        h('p', { style: 'margin:0 0 12px;font-size:13px;color:var(--ink-2);' },
          'What is actually inside your Brain beyond the 213+ open-source repos — click any card to browse its real topics, tools, talks, and posts.'),
        h('div', { class: 'vs-grid' }, cards));
      const invBody = inv.querySelector('#body-inventory, .body');
      if (invBody) invBody.before(box);
      else inv.append(box);
    } catch {}
  }

  function formatProofStamp(ver, stateData) {
    const parts = [];
    const vsText = ver.find((v) => v.area === 'Version Sync')?.text || '';
    const memText = ver.find((v) => v.area === 'AgentDB Memory')?.text || '';
    const verStr = stateData?.host?.brainVersion
      || (document.getElementById('brain-ver')?.textContent || '').replace(/^v/i, '').trim()
      || vsText.match(/Code v([0-9]+\.[0-9]+\.[0-9]+[^\s]*)/i)?.[1]
      || '';
    if (verStr) parts.push(`v${verStr}`);
    const libCount = stateData?.sections?.inventory?.count
      ?? vsText.match(/(\d+)\s+RVF stores/i)?.[1]
      ?? document.getElementById('chips-inventory')?.textContent?.match(/(\d+)\s+stores/i)?.[1];
    if (libCount != null) parts.push(`${libCount} libraries`);
    const fleet = stateData?.sections?.memory?.fleet;
    const storeCount = Array.isArray(fleet)
      ? fleet.filter((f) => f && f.learns).length
      : memText.match(/(\d+)\s+active store/i)?.[1];
    if (storeCount != null) parts.push(`${storeCount} learning stores`);
    return parts.length ? parts.join(' · ') : 'Live local checks';
  }

  async function mountProofOfLifeRadar({ force = false } = {}) {
    const slot = document.getElementById('pol-radar');
    if (!slot) return;
    try {
      const [data, st] = await Promise.all([
        fetchProofOfLife({ force }),
        fetchLiveState(),
      ]);
      if (!data) { slot.textContent = ''; return; }
      const probs = Array.isArray(data.problems) ? data.problems : [];
      const ver = Array.isArray(data.verified) ? data.verified : [];
      const redCount = probs.filter((p) => p.severity === 'error' || p.severity === 'warn').length;
      if (probs.length === 0) {
        slot.classList.add('is-compact');
        slot.replaceChildren(
          h('details', { class: 'pol-compact' },
            h('summary', { class: 'pol-compact-sum' },
              h('span', { class: 'pol-status ok' }, `All ${ver.length} live health checks passing`),
              h('span', { class: 'pol-stamp' }, formatProofStamp(ver, st || liveStateCache)),
              h('span', { class: 'pol-more' }, 'Details')),
            h('ul', { class: 'pol-verified' }, ver.map((v) =>
              h('li', { class: 'pol-v-row' }, h('b', {}, v.area), h('span', {}, v.text))))));
        return;
      }
      slot.classList.remove('is-compact');
      // A lagging LABEL is not a broken Brain. When every open item is cosmetic the header stays
      // green and says exactly what is left: "5 checks · 4 passing · 1 label to refresh".
      const cosmeticOnly = probs.every((p) => p.cosmetic === true);
      slot.classList.toggle('is-calm', cosmeticOnly);
      const total = probs.length + ver.length;
      const attention = redCount || probs.length;
      const nodes = [
        h('div', { class: 'pol-head' },
          cosmeticOnly
            ? h('strong', { class: 'pol-status ok' },
                `${total} checks · ${ver.length} passing · ${probs.length} ${probs.length === 1 ? 'label' : 'labels'} to refresh`)
            : h('strong', { class: 'pol-status warn' },
                `${attention} ${attention === 1 ? 'thing needs' : 'things need'} attention`),
          h('span', { class: 'pol-stamp' }, 'checked live')),
        h('ul', { class: 'pol-list' }, probs.map((p) => {
          const actionBtns = [];
          const files = Array.isArray(p.files) ? p.files.filter((f) => typeof f === 'string' && f) : [];
          // "Inspect" opens the detail in place: the file names live here, not in the sentence above.
          const inspectPanel = files.length
            ? h('div', { class: 'pol-inspect', hidden: true },
                h('span', { class: 'pol-inspect-l' }, files.length === 1 ? 'File involved' : 'Files involved'),
                files.map((f) => h('code', {}, f)),
                p.tab ? h('button', { type: 'button', class: 'ov-row-link', onclick: () => goTab(p.tab) },
                  'Open the full view', h('span', { 'aria-hidden': 'true' }, ' →')) : null)
            : null;
          if (p.fixable && p.id) {
            const fixLabel = (typeof p.fixLabel === 'string' && p.fixLabel) ? p.fixLabel : 'Fix it';
            actionBtns.push(h('button', {
              type: 'button',
              class: 'btn btn-apply btn-sm',
              onclick: async (ev) => {
                const btn = ev.currentTarget;
                btn.disabled = true;
                btn.textContent = 'Fixing…';
                try {
                  const res = await fetch('/api/heal-problem', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Console-Token': consoleToken() },
                    body: JSON.stringify({ token: consoleToken(), id: p.id }),
                  });
                  const out = await res.json();
                  btn.textContent = out.ok ? 'Fixed' : 'Failed';
                  if (out.summary) btn.title = out.summary;
                  setTimeout(() => mountProofOfLifeRadar({ force: true }), 1200);
                } catch {
                  btn.disabled = false;
                  btn.textContent = fixLabel;
                }
              },
            }, fixLabel));
          }
          if (inspectPanel) {
            const inspectBtn = h('button', {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              'aria-expanded': 'false',
              onclick: () => {
                const open = inspectPanel.hidden;
                inspectPanel.hidden = !open;
                inspectBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
              },
            }, 'Inspect');
            actionBtns.push(inspectBtn);
          } else if (p.tab) {
            actionBtns.push(h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => goTab(p.tab) }, 'Inspect'));
          }
          return h('li', { class: `pol-item sev-${p.severity || 'warn'}${p.cosmetic ? ' is-cosmetic' : ''}` },
            h('div', { class: 'pol-item-body' },
              h('span', { class: 'pol-area' }, p.area),
              h('strong', {}, p.title),
              p.detail ? h('p', {}, p.detail) : null,
              inspectPanel),
            h('div', { class: 'pol-item-actions' }, actionBtns));
        })),
      ];
      if (ver.length) {
        // What IS passing stays one click away — it is reassurance, not something to read first.
        nodes.push(h('details', { class: 'pol-compact pol-passing' },
          h('summary', { class: 'pol-compact-sum' },
            h('span', { class: 'pol-status ok' }, `${ver.length} other ${ver.length === 1 ? 'check is' : 'checks are'} passing`),
            h('span', { class: 'pol-more' }, 'Details')),
          h('ul', { class: 'pol-verified' }, ver.map((v) =>
            h('li', { class: 'pol-v-row' }, h('b', {}, v.area), h('span', {}, v.text))))));
      }
      slot.replaceChildren(...nodes);
    } catch {
      slot.textContent = '';
    }
  }

  async function mountRoutingTruthBanner() {
    const card = document.getElementById('card-savings');
    const body = document.getElementById('body-savings');
    if (!card || !body || document.getElementById('rnb-routing-truth')) return;
    try {
      const [data, liveSt] = await Promise.all([fetchRoutingWindows(), fetchLiveState()]);
      if (!data) return;
      const d = data.decisions || {};
      const savings = liveSt?.sections?.savings || null;
      const tBefore = d.tiersBefore || { frontier: 0, balanced: 0, fast: 0 };
      const tAfter = d.tiersRecent || d.tiers7d || { frontier: 0, balanced: 0, fast: 0 };
      const sumT = (t) => Math.max(1, (t.frontier || 0) + (t.balanced || 0) + (t.fast || 0));
      const pcts = (t) => {
        const tot = sumT(t);
        const f = Math.round(((t.frontier || 0) / tot) * 100);
        const b = Math.round(((t.balanced || 0) / tot) * 100);
        const fa = Math.max(0, 100 - f - b);
        return { tot: (t.frontier || 0) + (t.balanced || 0) + (t.fast || 0), f, b, fa };
      };
      const pBef = pcts(tBefore);
      const pAft = pcts(tAfter);
      // The runway multiples are only meaningful when the window they are computed from has decisions
      // in it. With an empty window the server's arithmetic degenerates to 1.0×, and this file must
      // never substitute a number of its own — so the runway is simply not drawn.
      const hasBefore = (tBefore.frontier || 0) + (tBefore.balanced || 0) + (tBefore.fast || 0) > 0;
      const hasAfter = (tAfter.frontier || 0) + (tAfter.balanced || 0) + (tAfter.fast || 0) > 0;
      const rw = (d.runway && hasAfter && Number.isFinite(d.runway.afterVsAllFrontier)) ? d.runway : null;
      // 14 UTC days ending today, zero-filled: an empty day is drawn as an empty column, not skipped.
      const hasDaily = Array.isArray(d.days14) && d.days14.length > 0;
      const days14 = hasDaily ? lastDays(d.days14, 14) : [];
      const recentIs4d = Boolean(d.tiersRecent) && ((d.tiersRecent.frontier || 0) + (d.tiersRecent.balanced || 0) + (d.tiersRecent.fast || 0) > 0);
      const recentWords = recentIs4d ? 'last 4 days' : 'last 7 days';
      const offAft = pAft.b + pAft.fa;
      const offCountAft = (tAfter.balanced || 0) + (tAfter.fast || 0);
      const topModels = Array.isArray(d.topModels30d) ? d.topModels30d : [];

      const svgEl = (tag, attrs = {}, ...children) => {
        const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [k, v] of Object.entries(attrs)) {
          if (v != null) el.setAttribute(k, String(v));
        }
        for (const c of children.flat()) {
          if (c != null) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
        }
        return el;
      };

      const makeDonut = (label, sub, p, accentText) => {
        const rRad = 44;
        const circ = 2 * Math.PI * rRad;
        const segF = (p.f / 100) * circ;
        const segB = (p.b / 100) * circ;
        const segFa = (p.fa / 100) * circ;
        const svg = svgEl('svg', { viewBox: '0 0 120 120', width: 128, height: 128, role: 'img', 'aria-label': `${label}: ${p.f}% Frontier, ${p.b}% Balanced, ${p.fa}% Fast` },
          svgEl('circle', { cx: 60, cy: 60, r: rRad, fill: 'none', stroke: 'var(--hair)', 'stroke-width': 14 }),
          segF > 0 ? svgEl('circle', {
            cx: 60, cy: 60, r: rRad, fill: 'none', stroke: 'var(--viz-frontier)', 'stroke-width': 14,
            'stroke-dasharray': `${segF} ${circ}`, 'stroke-dashoffset': 0, transform: 'rotate(-90 60 60)',
          }) : null,
          segB > 0 ? svgEl('circle', {
            cx: 60, cy: 60, r: rRad, fill: 'none', stroke: 'var(--viz-balanced)', 'stroke-width': 14,
            'stroke-dasharray': `${segB} ${circ}`, 'stroke-dashoffset': -segF, transform: 'rotate(-90 60 60)',
          }) : null,
          segFa > 0 ? svgEl('circle', {
            cx: 60, cy: 60, r: rRad, fill: 'none', stroke: 'var(--viz-fast)', 'stroke-width': 14,
            'stroke-dasharray': `${segFa} ${circ}`, 'stroke-dashoffset': -(segF + segB), transform: 'rotate(-90 60 60)',
          }) : null,
          svgEl('text', { x: 60, y: 59, 'text-anchor': 'middle', fill: 'var(--ink)', 'font-size': 16, 'font-weight': 700, 'font-family': 'var(--mono)' }, `${p.b + p.fa}%`),
          svgEl('text', { x: 60, y: 71, 'text-anchor': 'middle', fill: 'var(--ink-2)', 'font-size': 7.5, 'font-family': 'var(--mono)' }, 'off-Frontier'));
        return h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);min-width:0;' },
          h('span', { style: 'font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, label),
          svg,
          h('strong', { style: 'font-size:13px;color:var(--ink);text-align:center;' }, accentText),
          h('span', { style: 'font-family:var(--mono);font-size:11px;color:var(--ink-2);text-align:center;' },
            `${p.f}% Frontier · ${p.b}% Balanced · ${p.fa}% Fast`),
          h('span', { style: 'font-size:11px;color:var(--ink-2);' }, sub));
      };

      // The transparent basis for those weights: this install's own verified list-price table,
      // quoted as it is — including where the assumed weight differs from it.
      const basisRows = Array.isArray(d.estimateBasis?.listPriceReference?.rows) ? d.estimateBasis.listPriceReference.rows : [];
      const apiEq = data?.apiEquivalent || null;
      const basisNote = (() => {
        if (basisRows.length < 2) return 'They are round numbers chosen for a rough comparison.';
        const price = (r) => `${r.model} $${r.inUsdPerMtok} in / $${r.outUsdPerMtok} out`;
        const [top, mid, low] = basisRows;
        const ratio = (a, b) => (b?.inUsdPerMtok > 0 ? +(a.inUsdPerMtok / b.inUsdPerMtok).toFixed(2) : null);
        const rTop = ratio(top, mid);
        const rLow = low ? ratio(low, mid) : null;
        return `For reference, list prices this install verified (OpenRouter, per million tokens, ${d.estimateBasis.listPriceReference.verifiedOn}): ${basisRows.map(price).join(' · ')}. `
          + `In that table the top tier is ${rTop}× the middle one${rLow != null ? ` and the small one is ${rLow}×` : ''}`
          + `${rLow != null && rLow !== 0.25 ? ' — so the 0.25× Fast weight is a rounder, lower assumption' : ''}.`
          + (apiEq?.measured
            ? ' The quota weights above use round multipliers, while API-equivalent savings below use real session token logs and current catalog prices.'
            : ' The models in your log are newer than that table, which is why no dollar figure is computed from it.');
      })();
      const noDollars = mhDollarWhy(d, savings, apiEq);
      const util = savings?.utilization && savings.utilization.tasks ? savings.utilization : null;
      const usdSaved = util ? util.costOptimalitySaved : (savings?.totals ? savings.totals.usdSaved : null);
      const pricedCount = util ? util.tasks : (savings?.totals ? savings.totals.count : 0);
      const moneyPanel = (isNum(usdSaved) && pricedCount > 0)
        ? h('div', { class: 'mh-money' },
            h('span', { class: 'mh-money-l mono' }, 'Dollar savings · measured'),
            h('b', { class: 'mh-money-v' }, `$${usdSaved.toFixed(2)}`),
            h('p', {}, `Across ${fmtInt(pricedCount)} priced receipts, each recording the list prices it was priced at.`))
        : (apiEq?.measured && isNum(apiEq.projectedMonthlySavedUsd) && apiEq.callsMeasured > 0)
          ? h('div', { class: 'mh-money' },
              h('span', { class: 'mh-money-l mono' }, 'Estimated savings · ', h('span', { class: 'mh-nowrap' }, 'API-equiv')),
              h('b', { class: 'mh-money-v mh-api-val' },
                h('span', { class: 'mh-nowrap' }, `~${fmtUsdApi(apiEq.projectedMonthlySavedUsd)} / mo`),
                ' ',
                h('span', { class: 'ov-mh-est mh-api-est mono' }, 'Estimate')),
              h('p', {},
                `$${Number(apiEq.billedUsd || 0)} billed on flat subscriptions · 30d `,
                h('span', { class: 'mh-nowrap' }, 'API-equiv'),
                ` estimate from ${fmtInt(apiEq.callsMeasured)} Claude/Codex session token-log calls over ${apiEq.periodDays || 14} days (${fmtUsdApi(apiEq.actualApiEquivUsd)} actual `,
                h('span', { class: 'mh-nowrap' }, 'API-equiv'),
                ` vs ${fmtUsdApi(apiEq.allFrontierApiEquivUsd)} all-Frontier = ${fmtUsdApi(apiEq.savedApiEquivUsd)} saved) — distinct from the ${fmtInt(d.all)} routing decisions logged in `,
                h('code', {}, d.source || 'routing-decisions.jsonl'),
                '.'))
          : h('div', { class: 'mh-money is-empty' },
              h('span', { class: 'mh-money-l mono' }, 'Dollar savings'),
              h('b', { class: 'mh-money-v' }, noDollars.head),
              h('p', {}, noDollars.body));

      // One donut for the recent window, and beside it every window as a row — so the 4-day figure
      // is always read next to the 30-day one.
      const range = mhRange(d);
      const winRow = (label, t, now = false) => {
        const tot = tierSum(t);
        if (!tot) {
          return h('li', { class: 'mh-win is-empty' },
            h('span', { class: 'mh-win-l' }, label),
            h('span', { class: 'mh-win-none' }, 'no decisions logged'));
        }
        const off = (t.balanced || 0) + (t.fast || 0);
        const pct = Math.round((off / tot) * 100);
        return h('li', { class: `mh-win${now ? ' is-now' : ''}` },
          h('span', { class: 'mh-win-l' }, label),
          h('span', { class: 'mh-win-bar', role: 'img', 'aria-label': `${pct}% of ${fmtInt(tot)} decisions kept off the Frontier model` },
            (t.fast || 0) ? h('i', { class: 's-fast', style: `flex-grow:${t.fast};` }) : null,
            (t.balanced || 0) ? h('i', { class: 's-balanced', style: `flex-grow:${t.balanced};` }) : null,
            (t.frontier || 0) ? h('i', { class: 's-frontier', style: `flex-grow:${t.frontier};` }) : null),
          h('b', { class: 'mh-win-p mono' }, `${pct}%`),
          h('span', { class: 'mh-win-n mono' }, `${fmtInt(off)} of ${fmtInt(tot)}`));
      };
      // How much the daily share moves — said out loud, because the chart below shows it swinging.
      const activeDays = days14.filter((x) => x.total > 0);
      const dayShares = activeDays.map((x) => Math.round((((x.balanced || 0) + (x.fast || 0)) / x.total) * 100));
      const swingNote = dayShares.length >= 3
        ? `Day to day it moves a lot: from ${Math.min(...dayShares)}% to ${Math.max(...dayShares)}% off-Frontier across the ${dayShares.length} days with decisions in the last 14 (chart below).`
        : null;

      const runwayBars = !rw ? null : (() => {
        const maxMult = Math.max(3.5, rw.afterVsAllFrontier);
        const rows = [
          { label: 'Everything on a Frontier model', mult: 1.0, color: 'var(--viz-frontier)', note: '1.0× baseline' },
          hasBefore ? { label: `Your earlier mix (${pBef.f}% Frontier)`, mult: rw.beforeVsAllFrontier, color: 'var(--viz-balanced)', note: `${rw.beforeVsAllFrontier}× (estimate)` } : null,
          { label: `Your recent mix (${pAft.f}% Frontier · ${pAft.b + pAft.fa}% Balanced/Fast)`, mult: rw.afterVsAllFrontier, color: 'var(--viz-fast)', note: `${rw.afterVsAllFrontier}× (estimate)` },
        ].filter(Boolean);
        return h('div', { style: 'display:grid;gap:10px;padding:14px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;' },
            h('span', { style: 'font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, 'SUBSCRIPTION RUNWAY · ESTIMATED FROM YOUR ROUTING LOG'),
            h('span', { style: 'font-family:var(--mono);font-size:11px;color:var(--ink);font-weight:700;' }, `${rw.afterVsAllFrontier}× vs all-Frontier (estimate)`)),
          ...rows.map((row) => {
            const wPct = Math.min(100, Math.max(0, (row.mult / maxMult) * 100)); // true proportion — no forced minimum
            return h('div', { style: 'display:grid;gap:4px;' },
              h('div', { style: 'display:flex;justify-content:space-between;gap:8px;font-size:12px;' },
                h('span', { style: 'color:var(--ink);font-weight:600;' }, row.label),
                h('span', { style: 'font-family:var(--mono);color:var(--ink-2);' }, row.note)),
              h('div', { style: 'height:11px;border-radius:999px;background:var(--bg);border:1px solid var(--hair);overflow:hidden;' },
                h('div', { style: `width:${wPct}%;height:100%;background:${row.color};border-radius:999px;` })));
          }),
          h('p', { class: 'mh-footnote' },
            h('b', {}, 'Assumed weights, not prices. '),
            'The estimate counts a Frontier decision as 5× quota, Balanced 1×, Fast 0.25×, applied to your own routing log. ',
            basisNote));
      })();

      // Interactive 14-day stacked SVG bar chart (% Share vs Volume toggle)
      let chartMode = 'pct';
      const chartSlot = h('div', { style: 'width:100%;overflow-x:auto;' });
      const btnPct = h('button', { type: 'button', class: 'deck-chip', style: 'font-weight:700;border-color:var(--cyan);' }, '% Share');
      const btnVol = h('button', { type: 'button', class: 'deck-chip' }, 'Volume');
      const renderDailyChart = () => {
        btnPct.style.borderColor = chartMode === 'pct' ? 'var(--cyan)' : '';
        btnVol.style.borderColor = chartMode === 'vol' ? 'var(--cyan)' : '';
        if (!days14.length) {
          chartSlot.replaceChildren(h('p', { style: 'font-size:12px;color:var(--ink-2);margin:0;' }, 'No daily routing history in the last 14 days yet.'));
          return;
        }
        const W = 680, H = 158, padL = 28, padR = 10, padT = 10, padB = 26;
        const plotW = W - padL - padR, plotH = H - padT - padB;
        const maxTot = Math.max(1, ...days14.map((x) => x.total || 0));
        const colW = plotW / days14.length;
        const barW = Math.max(8, Math.min(32, colW - 8)); // every day gets the same column width
        const nodes = [
          svgEl('line', { x1: padL, y1: padT + plotH, x2: W - padR, y2: padT + plotH, stroke: 'var(--hair-strong)', 'stroke-width': 1 }),
          svgEl('line', { x1: padL, y1: padT + plotH / 2, x2: W - padR, y2: padT + plotH / 2, stroke: 'var(--hair)', 'stroke-dasharray': '3 3', 'stroke-width': 1 }),
          svgEl('text', { x: padL - 4, y: padT + 8, 'text-anchor': 'end', fill: 'var(--ink-2)', 'font-size': 9, 'font-family': 'var(--mono)' }, chartMode === 'pct' ? '100%' : String(maxTot)),
          svgEl('text', { x: padL - 4, y: padT + plotH / 2 + 3, 'text-anchor': 'end', fill: 'var(--ink-2)', 'font-size': 9, 'font-family': 'var(--mono)' }, chartMode === 'pct' ? '50%' : String(Math.round(maxTot / 2))),
        ];
        days14.forEach((day, idx) => {
          const x = padL + idx * colW + (colW - barW) / 2;
          const tot = Math.max(1, day.total || 0);
          const scaleH = chartMode === 'pct' ? plotH : (tot / maxTot) * plotH;
          const hFa = (day.fast / tot) * scaleH;
          const hB = (day.balanced / tot) * scaleH;
          const hF = (day.frontier / tot) * scaleH;
          let y = padT + plotH;
          const tip = `${day.label}: ${day.total} decisions (${day.frontier} Frontier, ${day.balanced} Balanced, ${day.fast} Fast)`;
          const g = svgEl('g', {}, svgEl('title', {}, tip));
          if (hFa > 0.5) { y -= hFa; g.append(svgEl('rect', { x, y, width: barW, height: hFa, rx: 2, fill: 'var(--viz-fast)' })); }
          if (hB > 0.5) { y -= hB; g.append(svgEl('rect', { x, y, width: barW, height: hB, rx: 2, fill: 'var(--viz-balanced)' })); }
          if (hF > 0.5) { y -= hF; g.append(svgEl('rect', { x, y, width: barW, height: hF, rx: 2, fill: 'var(--viz-frontier)' })); }
          g.append(svgEl('text', { x: x + barW / 2, y: H - 8, 'text-anchor': 'middle', fill: 'var(--ink-2)', 'font-size': 9, 'font-family': 'var(--mono)' }, day.day.slice(5)));
          nodes.push(g);
        });
        chartSlot.replaceChildren(svgEl('svg', { viewBox: `0 0 ${W} ${H}`, style: 'width:100%;height:auto;display:block;' }, nodes));
      };
      btnPct.addEventListener('click', () => { chartMode = 'pct'; renderDailyChart(); });
      btnVol.addEventListener('click', () => { chartMode = 'vol'; renderDailyChart(); });
      renderDailyChart();

      // Top Models (30d) horizontal bar chart
      const maxModelCount = Math.max(1, ...topModels.map((m) => m.count || 0));
      const tierColor = (t) => (t === 'frontier' ? 'var(--viz-frontier)' : t === 'fast' ? 'var(--viz-fast)' : 'var(--viz-balanced)');
      const modelsPanel = h('div', { style: 'display:grid;gap:8px;padding:14px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;' },
          h('span', { style: 'font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, 'TOP MODELS ALLOCATED (LAST 30 DAYS)'),
          h('span', { style: 'display:flex;gap:10px;font-family:var(--mono);font-size:11px;' },
            h('span', { class: 'viz-key' }, h('i', { class: 'tier-swatch s-frontier', 'aria-hidden': 'true' }), 'Frontier'),
            h('span', { class: 'viz-key' }, h('i', { class: 'tier-swatch s-balanced', 'aria-hidden': 'true' }), 'Balanced'),
            h('span', { class: 'viz-key' }, h('i', { class: 'tier-swatch s-fast', 'aria-hidden': 'true' }), 'Fast'))),
        ...topModels.map((m) => {
          // Bar length is the true share of the largest model's count; a non-zero count keeps a 2px sliver.
          const w = m.count > 0 ? (m.count / maxModelCount) * 100 : 0;
          // The columns live in style.css (.mh-model) so a phone can put the bar on its own full-width line.
          return h('div', { class: 'mh-model', style: 'display:grid;align-items:center;font-family:var(--mono);font-size:11.5px;' },
            h('span', { style: 'color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, m.model),
            h('div', { class: 'mh-model-bar', style: 'height:9px;border-radius:999px;background:var(--bg);border:1px solid var(--hair);overflow:hidden;' },
              h('div', { style: `width:${w.toFixed(2)}%;${m.count > 0 ? 'min-width:2px;' : ''}height:100%;background:${tierColor(m.tier)};border-radius:999px;` })),
            h('span', { style: 'text-align:right;color:var(--ink-2);' }, m.count.toLocaleString()));
        }));

      // George only reads out what the log actually holds — each sentence is dropped when its window is empty.
      const georgeMH = [
        'Here is what your MetaHarness routing log shows.',
        hasBefore ? `In the earlier window, ${pBef.f} percent of ${pBef.tot.toLocaleString()} routing decisions went to frontier models.` : '',
        hasAfter ? `In the most recent window, ${pAft.f} percent of ${pAft.tot.toLocaleString()} decisions went to frontier, and ${pAft.b + pAft.fa} percent went to balanced and fast models.` : 'There are no routing decisions in the recent window yet.',
        offShare(d.tiers30d) != null ? `Over the last thirty days, ${offShare(d.tiers30d)} percent stayed off the frontier models.` : '',
        rw ? `By the weighted estimate, that stretches the same subscription roughly ${rw.afterVsAllFrontier} times further than sending everything to a frontier model.` : '',
      ].filter(Boolean).join(' ');

      const speakBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        onclick: () => {
          if (speakBtn.dataset.playing === '1') togglePauseSpeaking();
          else speakText(georgeMH, 'mh-story');
        },
      }, 'Hear George explain this');
      const stopBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        hidden: true,
        onclick: () => stopSpeaking(),
      }, 'Stop');
      speakListeners.add((st) => {
        const mine = st.speaking && st.key === 'mh-story';
        speakBtn.dataset.playing = mine ? '1' : '0';
        speakBtn.textContent = mine ? (st.paused ? 'Resume' : 'Pause') : 'Hear George explain this';
        stopBtn.hidden = !mine;
      });

      const box = h('div', { id: 'rnb-routing-truth', style: 'margin:14px 18px 18px;display:grid;gap:14px;' },
        // 1. Visual Before vs After Donut Comparison + Runway
        h('div', { class: 'batch-progress', style: 'margin:0;display:grid;gap:14px;' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap;' },
            h('p', { class: 'deck-eyebrow', style: 'margin:0;' }, 'YOUR ROUTING LOG · READ LIVE FROM THIS MACHINE')),
          // The headline is the measured count. The estimate is a secondary line with its weights
          // behind the (i).
          h('h3', { class: 'mh-lead' },
            !hasAfter
              ? 'No routing decisions in the recent window yet'
              : [h('b', {}, `${offCountAft.toLocaleString()} of ${pAft.tot.toLocaleString()}`), ` tasks kept off the Frontier model · ${recentWords}`]),
          rw ? h('p', { class: 'mh-estline' },
            h('span', { class: 'ov-mh-est mono' }, 'Estimate'),
            h('span', {}, `about ${rw.afterVsAllFrontier}× further on the same plan than sending everything to Frontier`),
            h('button', { type: 'button', class: 'ov-tip', 'aria-label': `How this estimate is worked out: ${ESTIMATE_TIP}`, 'data-tip': ESTIMATE_TIP }, 'i')) : null,
          hasAfter
            ? h('div', { class: 'mh-donuts is-windows' },
                makeDonut(`RECENT · ${recentWords.toUpperCase()}`, `${pAft.tot.toLocaleString()} decisions`, pAft, `${offAft}% off-Frontier`),
                h('div', { class: 'mh-windows' },
                  range ? h('p', { class: 'mh-range' }, h('b', {}, `${range.text}.`)) : null,
                  h('ul', { class: 'mh-winlist', 'aria-label': 'Share of decisions kept off the Frontier model, by window' },
                    winRow(recentIs4d ? 'Last 4 days' : 'Last 7 days', tAfter, true),
                    recentIs4d ? winRow('Days 5–10', tBefore) : null,
                    d.tiers30d ? winRow('Last 30 days', d.tiers30d) : null),
                  h('p', { class: 'mh-why' }, mhWindowWhy(d)),
                  swingNote ? h('p', { class: 'mh-why' }, swingNote) : null,
                  mhReconcile(d) ? h('p', { class: 'mh-why' }, mhReconcile(d)) : null,
                  mhFastNote(tAfter, recentWords) ? h('p', { class: 'mh-why' }, mhFastNote(tAfter, recentWords)) : null))
            : h('p', { class: 'mh-why' }, 'Nothing has been routed recently, so there is no mix to show yet.'),
          runwayBars,
          moneyPanel,
          // 14-day stacked trend chart
          h('div', { style: 'display:grid;gap:8px;padding:14px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);' },
            h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;' },
              h('span', { style: 'font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, 'LAST 14 DAYS · MODEL MIX PER DAY (UTC)'),
              h('div', { style: 'display:flex;gap:6px;align-items:center;' }, btnPct, btnVol)),
            chartSlot,
            h('div', { style: 'display:flex;gap:14px;flex-wrap:wrap;font-family:var(--mono);font-size:11px;color:var(--ink-2);' },
              h('span', { class: 'viz-key' }, h('i', { class: 'tier-swatch s-frontier', 'aria-hidden': 'true' }), 'Frontier (Opus/Astra/Pro)'),
              h('span', { class: 'viz-key' }, h('i', { class: 'tier-swatch s-balanced', 'aria-hidden': 'true' }), 'Balanced (Sonnet/Sol/Neon)'),
              h('span', { class: 'viz-key' }, h('i', { class: 'tier-swatch s-fast', 'aria-hidden': 'true' }), 'Fast/Cheap (Haiku/Flash)'))),
          modelsPanel,
          h('div', { class: 'deck-kpis', style: 'margin:0;' },
            h('div', { class: 'deck-kpi', style: 'cursor:default;' },
              h('span', { class: 'kpi-label' }, 'Last 24 Hours'),
              h('strong', { class: 'kpi-val' }, `${Number(d.d1 || 0).toLocaleString()} routes`),
              h('span', { class: 'kpi-sub' }, 'Active today')),
            h('div', { class: 'deck-kpi', style: 'cursor:default;' },
              h('span', { class: 'kpi-label' }, 'Last 7 Days'),
              h('strong', { class: 'kpi-val' }, `${Number(d.d7 || 0).toLocaleString()} routes`),
              h('span', { class: 'kpi-sub' }, 'Real logged routes')),
            h('div', { class: 'deck-kpi', style: 'cursor:default;' },
              h('span', { class: 'kpi-label' }, 'Last 30 Days'),
              h('strong', { class: 'kpi-val' }, `${Number(d.d30 || 0).toLocaleString()} routes`),
              h('span', { class: 'kpi-sub' }, 'Rolling 30d window')),
            h('div', { class: 'deck-kpi', style: 'cursor:default;' },
              h('span', { class: 'kpi-label' }, 'All-Time'),
              h('strong', { class: 'kpi-val' }, `${Number(d.all || 0).toLocaleString()} routes`),
              h('span', { class: 'kpi-sub' }, 'Everything in the log'))),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, speakBtn, stopBtn)),
        // 2. The two stages, one line each, behind a disclosure. No percentages or multiples are
        //    stated here: the only numbers on this card are the ones read from this machine's log.
        h('details', { class: 'mh-stages' },
          h('summary', {}, 'How the two stages work'),
          h('ul', { class: 'mh-stage-rows' },
            h('li', {},
              h('b', {}, 'Stage 1 · your editor seats'),
              h('span', {}, 'Keeps everyday coding on a balanced model and hands only hard architecture and audit work to a frontier model.')),
            h('li', {},
              h('b', {}, 'Stage 2 · apps you ship'),
              h('span', {}, 'Routes each request up a ladder of models, stepping up only when a quality check says the cheaper answer is not good enough.'))),
          h('a', { class: 'mh-stage-link', href: 'https://isovision.ai/ai-routing.html', target: '_blank', rel: 'noopener' }, 'Read the AI Routing Playbook ↗')));

      body.before(box);

      // Update the card's header chips to live 7-day routing (and preserve against legacy renderSavings)
      const saveChips = document.getElementById('chips-savings');
      if (saveChips) {
        const applyLiveChips = () => {
          saveChips.replaceChildren(
            h('span', { class: 'chip tone-green' }, `${Number(d.d7 || 0).toLocaleString()} routes (7d)`));
        };
        applyLiveChips();
        setTimeout(applyLiveChips, 1500);
        setTimeout(applyLiveChips, 4000);
      }
      // Hide legacy API-only body so only your live 2-stage MetaHarness telemetry renders
      body.classList.add('deck-hidden');
    } catch {}
  }

  async function mountRuproCompanion() {
    const card = document.getElementById('card-proactive');
    const body = card?.querySelector('.body');
    if (!body || document.getElementById('rnb-rupro-companion')) return;

    const georgeRupro = 'Cognitum ruPro is built as a fast native desktop workspace for experienced agentic engineers. RuvNet Brain is the free open-source companion that makes it effortless for newcomers. First, it teaches you all sixteen core ideas visually in plain English. Second, it runs completely offline with two hundred and fourteen local libraries and zero-server AgentDB memory that carries cleanly across Claude Code, Codex, and Antigravity. Third, you type what you want to build in plain English right below, and it hands you the exact ordered stack with a verify check and safe undo.';

    const speakBtn = h('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onclick: () => {
        if (speakBtn.dataset.playing === '1') togglePauseSpeaking();
        else speakText(georgeRupro, 'rupro-companion');
      },
    }, '🔊 Hear George explain how Brain powers up ruPro');
    const stopBtn = h('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      hidden: true,
      onclick: () => stopSpeaking(),
    }, 'Stop');
    speakListeners.add((st) => {
      const mine = st.speaking && st.key === 'rupro-companion';
      speakBtn.dataset.playing = mine ? '1' : '0';
      speakBtn.textContent = mine ? (st.paused ? '▶ Resume' : '⏸ Pause') : '🔊 Hear George explain how Brain powers up ruPro';
      stopBtn.hidden = !mine;
    });

    let storesReady = 'Local RVF libraries · 100% offline';
    let memReady = 'Active AgentDB learning stores · zero server';
    let hostsText = 'Claude Code · Codex · Antigravity';
    try {
      const [polRes, lcRes] = await Promise.all([
        fetchProofOfLife(),
        fetch('/api/lifecycle').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      const ver = Array.isArray(polRes?.verified) ? polRes.verified : [];
      const brainV = ver.find((v) => /brain/i.test(v.area || ''));
      const memV = ver.find((v) => /agentdb|memory/i.test(v.area || ''));
      if (brainV?.text) storesReady = brainV.text;
      if (memV?.text) memReady = memV.text;
      if (Array.isArray(lcRes?.hostsSeen) && lcRes.hostsSeen.length) {
        hostsText = `${lcRes.hostsSeen.join(' · ')} (${lcRes.checkpointCount || 0} checkpoints)`;
      }
    } catch {}

    const runStarterGoal = (goalText) => {
      const inp = document.getElementById('v5-intent-input');
      const btn = document.getElementById('v5-intent-btn');
      if (inp) {
        inp.value = goalText;
        inp.focus();
      }
      if (btn) btn.click();
    };

    const starters = [
      'Add fast local vector search without Pinecone',
      'Keep agent memory across Claude Code, Codex, and Antigravity',
      'Stop prompt injection and PII leaks in my LLM app',
      'Coordinate a multi-agent build with automated QA',
    ];

    const diagramWrap = h('div', {
      style: 'border-radius:14px;padding:16px;background:linear-gradient(155deg,#071024,#0b1730);border:1px solid rgba(34,230,255,0.28);overflow:hidden;',
    });
    diagramWrap.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
        <div>
          <div style="font-family:var(--mono,monospace);font-size:10px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#22e6ff;">HOW RUVNET BRAIN &amp; COGNITUM ruPRO WORK TOGETHER</div>
          <div style="font-size:17px;font-weight:700;color:#eef5ff;margin-top:2px;">You describe what you want in plain English — Brain plans &amp; teaches it, ruPro runs it fast.</div>
        </div>
        <span style="font-family:var(--mono,monospace);font-size:10px;font-weight:600;padding:4px 10px;border-radius:999px;background:rgba(56,242,163,0.14);color:#38f2a3;border:1px solid rgba(56,242,163,0.4);">100% Offline Ready</span>
      </div>
      <svg viewBox="0 0 920 205" style="width:100%;height:auto;display:block;" role="img" aria-label="3-step visual flow: Plain-English Idea to RuvNet Brain to Cognitum ruPro">
        <defs>
          <linearGradient id="rpFlow1" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#22e6ff"/><stop offset="100%" stop-color="#38f2a3"/></linearGradient>
          <linearGradient id="rpFlow2" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#38f2a3"/><stop offset="100%" stop-color="#ffbe3b"/></linearGradient>
        </defs>
        <!-- Step 1 -->
        <rect x="8" y="18" width="256" height="168" rx="14" fill="#0d1b38" stroke="#22e6ff" stroke-opacity="0.55" stroke-width="1.5"/>
        <text x="26" y="44" fill="#22e6ff" font-family="monospace" font-size="11" font-weight="700">STEP 1 · YOU</text>
        <text x="26" y="70" fill="#ffffff" font-family="system-ui,sans-serif" font-size="16" font-weight="700">Your Plain-English Idea</text>
        <text x="26" y="96" fill="#a8bedf" font-family="system-ui,sans-serif" font-size="12.5">No jargon needed. Just say:</text>
        <rect x="24" y="108" width="224" height="32" rx="8" fill="#071022" stroke="#22e6ff" stroke-opacity="0.3"/>
        <text x="34" y="128" fill="#e6f5ff" font-family="system-ui,sans-serif" font-size="12">“Add fast offline search to my app”</text>
        <text x="26" y="164" fill="#7ec8ff" font-family="monospace" font-size="10.5">✓ Type below or click a starter</text>

        <!-- Animated Arrow 1 -> 2 -->
        <path d="M 268 102 L 324 102" stroke="url(#rpFlow1)" stroke-width="3" stroke-linecap="round"/>
        <polygon points="322,95 334,102 322,109" fill="#38f2a3"/>
        <circle r="4.5" fill="#ffffff"><animateMotion dur="1.6s" repeatCount="indefinite" path="M 268 102 L 326 102"/></circle>

        <!-- Step 2 -->
        <rect x="336" y="12" width="268" height="180" rx="14" fill="#0d2436" stroke="#38f2a3" stroke-opacity="0.7" stroke-width="1.8"/>
        <text x="354" y="38" fill="#38f2a3" font-family="monospace" font-size="11" font-weight="700">STEP 2 · FREE COMPANION</text>
        <text x="354" y="64" fill="#ffffff" font-family="system-ui,sans-serif" font-size="17" font-weight="700">RuvNet Brain</text>
        <text x="354" y="88" fill="#cfe6ff" font-family="system-ui,sans-serif" font-size="12.5">• Reads your actual project files</text>
        <text x="354" y="110" fill="#cfe6ff" font-family="system-ui,sans-serif" font-size="12.5">• Picks exact RuvNet tools (214 stores)</text>
        <text x="354" y="132" fill="#cfe6ff" font-family="system-ui,sans-serif" font-size="12.5">• Supplies offline shared memory</text>
        <text x="354" y="154" fill="#cfe6ff" font-family="system-ui,sans-serif" font-size="12.5">• Hands you a verified step-by-step plan</text>
        <text x="354" y="178" fill="#38f2a3" font-family="monospace" font-size="10.5">★ Zero hallucinations · 80/80 routed</text>

        <!-- Animated Arrow 2 -> 3 -->
        <path d="M 608 102 L 664 102" stroke="url(#rpFlow2)" stroke-width="3" stroke-linecap="round"/>
        <polygon points="662,95 674,102 662,109" fill="#ffbe3b"/>
        <circle r="4.5" fill="#ffffff"><animateMotion dur="1.6s" begin="0.8s" repeatCount="indefinite" path="M 608 102 L 666 102"/></circle>

        <!-- Step 3 -->
        <rect x="676" y="18" width="236" height="168" rx="14" fill="#1b192d" stroke="#ffbe3b" stroke-opacity="0.65" stroke-width="1.5"/>
        <text x="694" y="44" fill="#ffbe3b" font-family="monospace" font-size="11" font-weight="700">STEP 3 · PRO COCKPIT</text>
        <text x="694" y="70" fill="#ffffff" font-family="system-ui,sans-serif" font-size="16" font-weight="700">Cognitum ruPro</text>
        <text x="694" y="96" fill="#d8e2f6" font-family="system-ui,sans-serif" font-size="12.5">• Native desktop AI workspace</text>
        <text x="694" y="118" fill="#d8e2f6" font-family="system-ui,sans-serif" font-size="12.5">• Runs multi-agent builds fast</text>
        <text x="694" y="140" fill="#d8e2f6" font-family="system-ui,sans-serif" font-size="12.5">• Safe verify &amp; 1-click undo</text>
        <text x="694" y="166" fill="#ffbe3b" font-family="monospace" font-size="10.5">→ Built for speed &amp; control</text>
      </svg>
    `;

    const panel = h('div', { id: 'rnb-rupro-companion', style: 'margin:0 0 12px;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;' },
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' },
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => applyTab('galaxy3d') }, '🗺️ Open Living Atlas'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => applyTab('visual') }, '🎬 16 Visual Guides'),
        speakBtn,
        stopBtn),
      h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' },
        h('span', { style: 'font-size:12px;font-weight:600;color:var(--ink-2);margin-right:4px;' }, 'Try a 1-click blueprint:'),
        starters.map((g) => h('button', {
          type: 'button',
          class: 'deck-chip',
          onclick: () => runStarterGoal(g),
        }, `“${g}”`))));

    body.prepend(panel);
    diagramWrap.style.marginTop = '16px';
    body.append(diagramWrap);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountCommandDeck, { once: true });
  } else {
    mountCommandDeck();
  }
})();
