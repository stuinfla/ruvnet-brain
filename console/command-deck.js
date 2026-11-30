/* RuvNet Brain Console — 5-Tab Command Deck + Live Health Strip + Voice Advisor
 * Additive, zero-breakage layer over existing console cards and APIs. */
(() => {
  const TABS = [
    {
      id: 'overview',
      label: 'Overview',
      subtitle: 'Ask RuvNet Brain, transparent updates, rUv radar & active machine state',
      show: [
        'card-ask-brain',
        'card-update-cockpit',
        'card-whats-new-radar',
        'card-why-trust',
        'card-brain',
        'card-easy-button',
        'card-whats-inside',
        'group-suggested',
        'card-star-ask',
      ],
      subShow: { 'group-suggested': ['card-recs', 'card-capabilities'] },
      autoOpen: ['card-capabilities'],
    },
    {
      id: 'brainstory',
      label: 'The Story (7-Step)',
      short: 'The Story',
      subtitle: 'Visual-first 7-step interactive storyboard — how AI building goes from guesswork & chaos to effortless clarity with RuvNet Brain & Cognitum ruPro',
      show: ['card-brain-story'],
      subShow: {},
      autoOpen: [],
    },
    {
      id: 'universe',
      label: 'Ask & Stories',
      subtitle: 'Ask any question in plain English, dive inside all 6 RuvNet pillars & RuVector, and watch 4-beat visual stories',
      show: ['card-universe-3d'],
      subShow: {},
      autoOpen: [],
    },
    {
      id: 'galaxy3d',
      label: 'Living Atlas',
      subtitle: '4-Layer Living RuvNet Brain Atlas — Ideas & Philosophies ⇄ Repos & Engines Inside ⇄ Gists, x.ruv.io, Talks & ADRs',
      show: ['card-galaxy-3d'],
      subShow: {},
      autoOpen: [],
    },
    {
      id: 'visual',
      label: 'How it works',
      subtitle: '15 animated visual guides to RuVector, AgentDB, RSI, Swarms & RuView',
      show: ['card-visual-stack'],
      subShow: {},
      autoOpen: [],
    },
    {
      id: 'tools',
      label: 'Tools & Updates',
      subtitle: 'Keep Everything Updated, What’s New from rUv, installed editors & knowledge stores',
      show: ['card-update-cockpit', 'card-whats-new-radar', 'card-why-trust', 'card-whats-inside', 'group-inventory', 'group-suggested', 'card-inventory'],
      subShow: {
        'group-inventory': ['card-stack', 'card-wiring'],
        'group-suggested': ['card-suite-update', 'card-settings'],
      },
      autoOpen: ['card-update-cockpit', 'card-stack'],
    },
    {
      id: 'memory',
      label: 'AgentDB & Memory',
      subtitle: 'Persistent cross-host learning — active AgentDB stores & checkpoints',
      show: ['group-prove', 'group-suggested', 'card-lessons'],
      subShow: {
        'group-prove': ['card-memory'],
        'group-suggested': ['card-v5-lifecycle-hygiene'],
      },
      autoOpen: ['card-memory', 'card-v5-lifecycle-hygiene'],
    },
    {
      id: 'metaharness',
      label: 'MetaHarness & Prompts',
      short: 'MetaHarness',
      subtitle: 'Smart model routing — live 24h / 7d / 30d / all-time routes & policy',
      show: ['group-prove'],
      subShow: { 'group-prove': ['card-savings', 'card-gates'] },
      autoOpen: ['card-savings'],
    },
    {
      id: 'actualize',
      label: 'ruPro Companion',
      subtitle: 'Newcomer on-ramp to RuvNet & Cognitum ruPro — plain English in, verified blueprint out',
      show: ['group-suggested'],
      subShow: { 'group-suggested': ['card-proactive'] },
      autoOpen: ['card-proactive'],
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

  const ALL_TOP_IDS = [
    'card-brain-story',
    'card-universe-3d',
    'card-galaxy-3d',
    'card-visual-stack',
    'card-ask-brain',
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

  function applyTab(tabId, conceptSlug = null) {
    const tab = TABS.find((t) => t.id === tabId) || TABS[0];
    activeTab = tab.id;
    try { localStorage.setItem('rnb-deck-tab', tab.id); } catch {}
    const safeConcept = conceptSlug && SAFE_CONCEPT_RE.test(conceptSlug) ? conceptSlug : null;

    // Also keep the long hero intro & redundant qgroup wrapper headers tucked when using focused tabs
    const intro = document.querySelector('main > .intro');
    if (intro) intro.classList.toggle('deck-hidden', tab.id !== 'all');
    document.querySelectorAll('.qgroup > .qgroup-head').forEach((hd) => {
      hd.classList.toggle('deck-hidden', tab.id !== 'all');
    });

    const receipts = document.getElementById('card-receipts');
    if (receipts) receipts.classList.toggle('deck-hidden', tab.id !== 'all');

    for (const id of ALL_TOP_IDS) {
      const el = document.getElementById(id);
      if (!el) continue;
      const visible = tab.show === null || tab.show.includes(id);
      el.classList.toggle('deck-hidden', !visible);
    }
    const sysDeck = document.getElementById('cmd-deck-system');
    if (sysDeck) {
      sysDeck.classList.toggle('deck-hidden', tab.show !== null && tab.id !== 'overview');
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

    // Lazy-load the 12-Step Interactive Storyboard iframe on first open
    if (tab.id === 'brainstory') {
      const iframe = document.getElementById('rnb-story-iframe');
      if (iframe && !iframe.getAttribute('src')) {
        iframe.setAttribute('src', iframe.getAttribute('data-src') || '/brain-story.html');
      }
      const sCard = document.getElementById('card-brain-story');
      if (sCard) sCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    // Lazy-load the 3D WebGPU Knowledge Universe iframe on first open of the tab & scroll cleanly into view
    if (tab.id === 'universe') {
      const iframe = document.getElementById('rnb-universe-iframe');
      if (iframe && !iframe.getAttribute('src')) {
        iframe.setAttribute('src', iframe.getAttribute('data-src') || '/story-universe.html');
      }
      const uCard = document.getElementById('card-universe-3d');
      if (uCard) setTimeout(() => uCard.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
    if (tab.id === 'galaxy3d') {
      const iframe = document.getElementById('rnb-galaxy-iframe');
      const baseSrc = iframe?.getAttribute('data-src') || '/universe.html';
      const targetSrc = safeConcept ? `${baseSrc}?concept=${encodeURIComponent(safeConcept)}` : baseSrc;
      if (iframe && iframe.getAttribute('src') !== targetSrc) {
        iframe.setAttribute('src', targetSrc);
      }
      const gCard = document.getElementById('card-galaxy-3d');
      if (gCard) {
        gCard.dataset.activeConcept = safeConcept || '';
        setTimeout(() => gCard.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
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

  function refreshKpis() {
    if (document.hidden) return;
    const s = readLiveSnapshot();
    setIfChanged(document.getElementById('kpi-brain-val'), 'textContent', s.brainOn ? 'ON · Active' : 'OFF · Paused');
    setIfChanged(document.getElementById('kpi-brain-dot'), 'className', `kpi-dot ${s.brainOn ? 'dot-green' : 'dot-red'}`);
    setIfChanged(
      document.getElementById('kpi-stores-val'),
      'textContent',
      s.stores ? `${s.stores.replace('stores', 'libraries')} · local` : 'Local libraries',
    );

    const clean = /none needed|0 proposals/i.test(s.recsChip);
    setIfChanged(document.getElementById('kpi-recs-val'), 'textContent', clean ? 'All clean ✓' : s.recsChip);
    setIfChanged(document.getElementById('kpi-recs-dot'), 'className', `kpi-dot ${clean ? 'dot-green' : 'dot-amber'}`);

    if (s.stackChip && s.stackChip !== '…') {
      setIfChanged(document.getElementById('kpi-stack-val'), 'textContent', s.stackChip);
    }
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
    if (btn) btn.textContent = '⏳ Loading George…';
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
    if (btn) btn.textContent = speaking ? '■ Stop George' : '🔊 Speak briefing (George)';
    if (pauseBtn) {
      pauseBtn.hidden = !speaking;
      pauseBtn.textContent = paused ? '▶ Resume' : '⏸ Pause';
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
    if (micBtn) { micBtn.classList.add('is-listening'); micBtn.textContent = '● Listening…'; }
    recognition.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript || '';
      if (transcript) handleVoiceQuery(transcript);
    };
    recognition.onerror = () => {
      listening = false;
      if (micBtn) { micBtn.classList.remove('is-listening'); micBtn.textContent = '🎙 Talk to Brain'; }
    };
    recognition.onend = () => {
      listening = false;
      if (micBtn) { micBtn.classList.remove('is-listening'); micBtn.textContent = '🎙 Talk to Brain'; }
    };
    recognition.start();
  }

  function mountCommandDeck() {
    const main = document.getElementById('main');
    if (!main || document.getElementById('cmd-deck')) return;

    const kpiStrip = h('div', { class: 'deck-kpis', role: 'region', 'aria-label': 'Live RuvNet Stack Health' },
      h('button', { type: 'button', class: 'deck-kpi', onclick: () => applyTab('overview') },
        h('span', { class: 'kpi-label' }, h('span', { class: 'kpi-dot dot-green', id: 'kpi-brain-dot' }), 'Brain Power'),
        h('strong', { class: 'kpi-val', id: 'kpi-brain-val' }, 'ON · Active'),
        h('span', { class: 'kpi-sub' }, 'Grounds every answer in real source')),
      h('button', { type: 'button', class: 'deck-kpi', onclick: () => applyTab('metaharness') },
        h('span', { class: 'kpi-label' }, h('span', { class: 'kpi-dot dot-cyan' }), 'Honest Answers'),
        // A behaviour, not a score: no percentage is shown here because none is measured live.
        h('strong', { class: 'kpi-val' }, 'Source-cited · abstains if unsure'),
        h('span', { class: 'kpi-sub' }, 'Says “not in the corpus” instead of guessing')),
      h('button', { type: 'button', class: 'deck-kpi', onclick: () => applyTab('tools') },
        h('span', { class: 'kpi-label' }, h('span', { class: 'kpi-dot dot-cyan' }), 'Living Knowledge'),
        h('strong', { class: 'kpi-val', id: 'kpi-stores-val' }, 'Local libraries'),
        h('span', { class: 'kpi-sub' }, 'Repos, gists, talks & x.ruv.io')),
      h('button', { type: 'button', class: 'deck-kpi', onclick: () => applyTab('overview') },
        h('span', { class: 'kpi-label' }, h('span', { class: 'kpi-dot dot-amber', id: 'kpi-recs-dot' }), 'Action Queue'),
        h('strong', { class: 'kpi-val', id: 'kpi-recs-val' }, 'Checking…'),
        h('span', { class: 'kpi-sub', id: 'kpi-stack-val' }, 'Safe one-click fixes with undo')),
    );

    const voiceBar = h('div', { class: 'deck-voice' },
      h('div', { class: 'deck-voice-left' },
        h('button', { type: 'button', class: 'btn btn-apply deck-mic', id: 'deck-mic-btn', onclick: toggleMic }, '🎙 Talk to Brain'),
        h('button', {
          type: 'button', class: 'btn btn-ghost deck-speak', id: 'deck-speak-btn',
          onclick: () => (speaking ? stopSpeaking() : speakText(buildStatusBriefing(), 'briefing')),
        }, '🔊 Speak briefing (George)'),
        h('button', {
          type: 'button', class: 'btn btn-ghost deck-speak', id: 'deck-pause-btn',
          hidden: true,
          onclick: togglePauseSpeaking,
        }, '⏸ Pause'),
        h('span', { class: 'deck-voice-hint' }, 'Ask if it’s working, or describe what you’re building in plain English')),
      h('div', { class: 'deck-quick-asks' },
        h('button', { type: 'button', class: 'deck-chip', onclick: () => handleVoiceQuery('Is everything actually working?') }, 'Is everything working?'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => handleVoiceQuery('How are Ruflo and AgentDB running?') }, 'Is AgentDB alive?'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => handleVoiceQuery('Add local vector search and secure prompts') }, 'Open ruPro Companion →')),
      h('p', { class: 'deck-voice-reply', id: 'voice-reply', hidden: true, role: 'status', 'aria-live': 'polite' }),
    );

    const tabBar = h('nav', { class: 'deck-tabs', role: 'tablist', 'aria-label': 'Console views' },
      TABS.map((t) => h('button', {
        type: 'button',
        class: 'deck-tab',
        role: 'tab',
        'data-tab': t.id,
        'aria-selected': t.id === activeTab ? 'true' : 'false',
        // The rail must fit ONE row, so two long names show a short form; the full name stays as the
        // accessible name and the tooltip (and the strip under the rail spells the view out).
        'aria-label': t.label,
        title: t.subtitle,
        onclick: () => applyTab(t.id),
      }, t.short || t.label)),
    );

    const stickyTabs = h('div', { class: 'deck-tabs-sticky', id: 'deck-tabs-sticky' }, tabBar);

    const quickTour = h('div', { id: 'rnb-whatsnew-tour', class: 'mc-quick-tour' },
      h('div', { class: 'mc-quick-tour-copy' },
        h('div', { id: 'rnb-quick-tour-kicker', class: 'mc-quick-tour-kicker mono' }, 'QUICK TOUR · FIRST 60 SECONDS'),
        h('div', { class: 'mc-quick-tour-title' }, 'New or just upgraded? Jump straight into the visual highlights:')),
      h('div', { class: 'mc-quick-tour-chips' },
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('brainstory') }, '🎬 7-Step Story'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('galaxy3d') }, '🗺️ Living Atlas'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('universe') }, '📖 Ask & Stories'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('visual') }, '⚡ 16 Visual Guides'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('metaharness') }, '📊 3×–5× Runway'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('actualize') }, '🚀 ruPro Flow')));

    const voiceTourDrawer = h('details', { class: 'mc-sub-drawer', id: 'mc-voice-tour-drawer' },
      h('summary', { class: 'mc-sub-summary' },
        h('span', { class: 'mc-sub-title' }, '🎙 Voice Briefing & 60-Second Guided Tours'),
        h('span', { class: 'mc-sub-meta mono' }, 'George narration · 7-Step Story · Living Atlas · 16 Visual Guides'),
        h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')),
      h('div', { class: 'mc-sub-body' },
        voiceBar,
        quickTour));

    const polRadar = h('div', { class: 'pol-radar', id: 'pol-radar', role: 'region', 'aria-label': 'Active Proof of Life & Problem Radar' },
      h('p', { class: 'pol-loading' }, 'Checking live health…'));

    // The deck is a slim telemetry strip, not a second hero: version · what this view is · where the
    // knowledge is being read from. (No <h1> here — the page's one <h1> lives in the intro.)
    const deckStrip = () => h('div', { class: 'deck-head' },
      h('p', { class: 'deck-eyebrow', id: 'deck-ver-eyebrow' }, 'COMMAND DECK'),
      h('p', { class: 'deck-sub', id: 'deck-tab-sub' }, TABS[0].subtitle),
      h('span', { class: 'deck-live mono', id: 'deck-live-mode', title: 'Where the knowledge your AI searches is read from — measured live on this machine' },
        h('span', { class: 'mc-live-dot is-wait', id: 'deck-live-dot', 'aria-hidden': 'true' }),
        h('span', { id: 'deck-live-text' }, 'Reading this machine…')));

    // Live health belongs right under the question box (Ask is the hero); it falls back to the Trust
    // drawer, and — on a page with neither — stays inside the deck itself.
    const askAnchor = document.getElementById('card-ask-brain');
    const trustAnchor = document.getElementById('card-why-trust');
    const sysAnchor = (askAnchor && askAnchor.parentNode === main) ? askAnchor
      : (trustAnchor && trustAnchor.parentNode === main) ? trustAnchor
        : null;

    let deck;
    if (sysAnchor) {
      deck = h('section', { class: 'cmd-deck mc-deck-hero mc-deck-strip', id: 'cmd-deck', 'aria-label': 'RuvNet Brain Command Deck' },
        deckStrip());
      const sysDeck = h('section', { class: 'cmd-deck mc-system-deck', id: 'cmd-deck-system', 'aria-label': 'Live System Health & Proactivity Controls' },
        polRadar,
        kpiStrip,
        voiceTourDrawer);
      main.prepend(deck);
      main.prepend(stickyTabs);
      sysAnchor.insertAdjacentElement('afterend', sysDeck);
    } else {
      deck = h('section', { class: 'cmd-deck mc-deck-strip', id: 'cmd-deck', 'aria-label': 'RuvNet Brain Command Deck' },
        deckStrip(),
        polRadar,
        kpiStrip,
        voiceTourDrawer);
      main.prepend(deck);
      main.prepend(stickyTabs);
    }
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
            h('div', { style: 'font-family:var(--mono,monospace);font-size:11px;letter-spacing:0.09em;text-transform:uppercase;color:#6ee7c8;font-weight:700;' }, '12-STEP INTERACTIVE STORYBOARD · BEFORE → WITH RUVNET BRAIN → COGNITUM ruPRO'),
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
          title: 'RuvNet Brain → Cognitum ruPro 12-Step Interactive Storyboard',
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
    window.addEventListener('hashchange', applyHashNavigation);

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

    refreshKpis();
    setTimeout(refreshKpis, 1200);
    setInterval(() => {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(refreshKpis, { timeout: 1500 });
      else refreshKpis();
    }, 5000);
    mountRoutingTruthBanner();
    mountProactivityCoachCard();
    mountProofOfLifeRadar();
    mountLivingSourcesSpotlight();
    mountRuproCompanion();
    window.RNBDeck = {
      goTab: applyTab,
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
      summary: 'Quiet until you explicitly ask search_ruvnet or open /rnbc (alias /rvbc), while keeping error alerts active.',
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
        ? 'Quiet on-demand (advocacy 1) waits until you explicitly ask search_ruvnet or open /rnbc (alias /rvbc), while keeping error alarms active.'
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

  async function mountProactivityCoachCard() {
    const deck = document.getElementById('cmd-deck-system') || document.getElementById('cmd-deck') || document.getElementById('main');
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
        angle: -62,
        label: 'Off',
        icon: '📖',
        metaphor: 'Reference Book',
        badge: 'Manual Only',
        accent: '#94a3b8',
        oneLiner: 'Stays 100% silent until you explicitly ask search_ruvnet or open /rnbc (alias /rvbc).',
        chips: ['🔇 0 Unprompted Tips', '🛠️ Manual Swarms Only', '📚 On-Demand Lookup'],
        example: 'Your editor runs untouched — Brain waits quietly on the shelf until you call it.',
        whenToUse: 'Only pick Off if proactive tips ever interrupt your specific workflow.',
        willDo: [
          'Answers instantly whenever you call search_ruvnet or open /rnbc.',
          'Keeps all local RVF libraries and AgentDB memory ready on demand.',
          'Still alerts you on genuine critical failures.',
        ],
        neverDo: [
          'Never injects proactive suggestions into your prompts.',
          'Never offers parallel Ruflo swarms automatically.',
          'Never modifies files or installs packages.',
        ],
        george: 'Off mode is like a reference book on your shelf. It stays completely quiet until you pull it down and ask. We recommend High for almost everyone, so only pick Off if tips ever get in your way.',
      },
      low: {
        id: 'low',
        dialValue: 3,
        angle: 0,
        label: 'Low',
        icon: '💡',
        metaphor: 'Quiet Whisper',
        badge: 'Light Touch',
        accent: '#38bdf8',
        oneLiner: 'Taps your shoulder at most once per session on obvious wins — never nags.',
        chips: ['💬 Max 1 Tip / Session', '⏳ 5-Turn Cooldown', '🤝 Swarms Only If Asked'],
        example: '“Hey, RVF HNSW could speed up your vector search — totally optional.” + /rnbc link.',
        whenToUse: 'Only step down to Low if High feels a bit too active for your taste.',
        willDo: [
          'Tracks anonymous concept tags across Claude Code, Codex & Antigravity (0 secrets).',
          'Offers at most 1 calm plain-English tip per session with a visual /rnbc link.',
          'Stays completely silent on Turn 1 and small quick tasks.',
        ],
        neverDo: [
          'Never offers Ruflo parallel swarms unless you ask.',
          'Never interrupts Turn 1 or trivial questions.',
          'Never edits files or forces a single tool.',
        ],
        george: 'Low mode is a quiet whisper. It stays silent on turn one and chimes in at most once per session when a RuvNet tool is an obvious win. Pick Low only if High feels too active.',
      },
      high: {
        id: 'high',
        dialValue: 5,
        angle: 62,
        label: 'High',
        icon: '🧭',
        metaphor: 'Senior Architect',
        badge: '★ Recommended',
        accent: '#34d399',
        oneLiner: `Turns rUv’s hidden superpowers ON & sizes optional Ruflo swarms to your ${cores}-core machine.`,
        chips: ['⚡ All 11 RuvNet Pillars', `🖥️ Up to ${hwWorkers} Ruflo Workers`, '🔒 Never Forces or Edits'],
        example: `“Your ${cores}-core machine has headroom for ${hwWorkers} parallel Ruflo workers — want to fan this out?”`,
        whenToUse: 'Recommended default for almost everyone — unlocks RSI, QE, MetaHarness, AIMDS & Ruflo automatically.',
        willDo: [
          'Spots wins across all 11 RuvNet pillars (RVF, Ruflo, AgentDB, RSI, QE, MetaHarness, AIMDS).',
          `Measures live CPU & RAM (${cores} cores here) to offer safe parallel Ruflo swarms (up to ${hwWorkers} workers).`,
          'Carries context seamlessly across Claude Code, Codex & Antigravity with live git delta.',
        ],
        neverDo: [
          'Never forces a tool or launches a swarm without your okay.',
          'Never edits files behind your back (speech & guidance only).',
          'Never saves raw prompts, code, or secrets on disk.',
        ],
        george: 'High mode is the recommended default — like a senior architect beside you. It turns on RuvNet’s hidden superpowers across all eleven pillars, sizes optional Ruflo swarms to your live hardware, and explains everything in plain English without ever forcing a single tool.',
      },
    };
    const ORDER = ['off', 'low', 'high'];

    const toTier = (v) => {
      const s = String(v ?? '5').toLowerCase();
      if (s === '0' || s === '1' || s === 'off' || s === 'none') return 'off';
      if (s === '2' || s === '3' || s === 'low' || s === 'balanced' || s === 'important-only') return 'low';
      return 'high';
    };

    let activeTier = 'high';
    let detailsOpen = false;
    let compareOpen = false;
    let videoOpen = false;
    try {
      // The saved level comes from the one live state read (/api/state). There is no GET route for
      // advocacy — only POST /api/save-advocacy — so nothing else is fetched here.
      const st = await fetchLiveState();
      const cur = st?.sections?.userSettings?.effectiveValues?.advocacy
        ?? st?.sections?.userSettings?.values?.advocacy
        ?? st?.userSettings?.values?.advocacy
        ?? st?.advocacy?.values?.advocacy
        ?? 5;
      activeTier = toTier(cur);
      if (st) syncTopChipsFromState(st);
    } catch { /* default high */ }

    // Everything below is styled by .mc-coach-* rules in style.css (Dark Obsidian + Warm Paper);
    // the only colour set from here is which tier is active (data-tier / data-state).
    const statusPill = h('span', { class: 'mc-coach-status mono', 'data-state': 'ok' },
      '✓ Live across Claude Code · Codex · Antigravity');
    const setStatus = (state, text) => {
      statusPill.dataset.state = state;
      statusPill.textContent = text;
    };

    const dialSvgHost = h('div', { class: 'mc-coach-dial' });
    const pillBarHost = h('div', { class: 'mc-coach-tiers', role: 'group', 'aria-label': 'Proactivity level' });
    const readoutHost = h('div', { class: 'mc-coach-readout' });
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
          <span class="mc-coach-video-kicker">▶ SYSTEMS ARCHITECT EXPLAINER · AUTO-SHRINKS WHEN FINISHED</span>
          <button type="button" id="rnb-proactive-video-close" class="mc-coach-video-close">✕ Shrink &amp; Close</button>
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
      renderReadout();
    };
    const closeVideoModal = () => {
      if (!videoOpen) return;
      const vid = document.getElementById('rnb-proactive-video');
      videoOpen = false;
      if (vid) vid.pause();
      videoModal.classList.remove('is-open');
      renderReadout();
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

    // Compact clickable preview card (opens the lightbox)
    const videoThumbCard = h('button', {
      type: 'button',
      id: 'rnb-proactive-video-thumb',
      class: 'mc-coach-thumb',
      'aria-label': 'Expand and play 90-second Systems Architect explainer video',
      onclick: openVideoModal,
    });
    videoThumbCard.innerHTML = `
      <img src="/assets/video/proactive-architect-poster.jpg" alt="Systems Architect Explainer preview" />
      <div class="mc-coach-thumb-scrim"><span class="mc-coach-thumb-play">▶</span></div>
      <div class="mc-coach-thumb-meta">
        <span>EXPLAINER · 1:29</span>
        <span class="mc-coach-thumb-cta">⤢ CLICK TO EXPAND</span>
      </div>
    `;
    const videoDrawer = h('div', { id: 'rnb-proactivity-video-drawer', hidden: true });
    const compareDrawer = h('div', {
      id: 'rnb-harness-compare-drawer',
      class: 'mc-coach-compare',
      hidden: true,
    });
    compareDrawer.innerHTML = `
      <div class="mc-coach-compare-head">
        <span class="mc-coach-compare-kicker">ARCHITECTURE A vs. B · WHAT YOU KEEP + WHAT YOU UNLOCK</span>
        <span class="mc-coach-compare-note">Keep 100% of Claude Code / Codex / Grok / Antigravity + snap on 8 next-gen layers</span>
      </div>
      <svg class="mc-coach-compare-svg" viewBox="0 0 960 356" role="img" aria-label="A-B Architecture comparison: Left shows Standalone Claude Code, Codex, Grok or Antigravity with core coding box and 8 empty dashed slots; Right shows the same core coding box plus 8 glowing next-generation RuvNet Brain capability modules">
        <defs>
          <linearGradient id="abArrowGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#38bdf8"/>
            <stop offset="100%" stop-color="#34d399"/>
          </linearGradient>
          <linearGradient id="abNextGenBorder" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#34d399"/>
            <stop offset="55%" stop-color="#38bdf8"/>
            <stop offset="100%" stop-color="#a78bfa"/>
          </linearGradient>
        </defs>

        <!-- LEFT SIDE (A): STANDALONE AI TOOL -->
        <rect x="12" y="12" width="320" height="332" rx="14" fill="#0b1222" stroke="#334155" stroke-width="1.3"/>
        <text x="28" y="36" fill="#94a3b8" font-family="monospace" font-size="10.5" font-weight="700" letter-spacing="0.06em">A · STANDALONE AI TOOL</text>
        <text x="28" y="55" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="14" font-weight="700">Claude Code / Codex / Grok / AGY</text>

        <!-- Core Box (What it DOES have) -->
        <rect x="26" y="68" width="292" height="60" rx="10" fill="#132238" stroke="#60a5fa" stroke-width="1.4"/>
        <text x="40" y="91" fill="#93c5fd" font-family="system-ui,sans-serif" font-size="12.5" font-weight="700">✓ Core AI Coding Engine</text>
        <text x="40" y="112" fill="#cbd5e1" font-family="system-ui,sans-serif" font-size="11">Code edits · Terminal · Single-session chat</text>

        <!-- Empty Dashed Slots (What is MISSING) -->
        <text x="28" y="148" fill="#64748b" font-family="monospace" font-size="9.5" font-weight="700">NOT INCLUDED OUT OF THE BOX:</text>
        <g fill="#080e1a" stroke="#334155" stroke-width="1.1" stroke-dasharray="4 4">
          <rect x="26" y="158" width="140" height="36" rx="8"/>
          <rect x="178" y="158" width="140" height="36" rx="8"/>
          <rect x="26" y="202" width="140" height="36" rx="8"/>
          <rect x="178" y="202" width="140" height="36" rx="8"/>
          <rect x="26" y="246" width="140" height="36" rx="8"/>
          <rect x="178" y="246" width="140" height="36" rx="8"/>
          <rect x="26" y="290" width="140" height="36" rx="8"/>
          <rect x="178" y="290" width="140" height="36" rx="8"/>
        </g>
        <g fill="#475569" font-family="system-ui,sans-serif" font-size="10.5" text-anchor="middle">
          <text x="96" y="180">— No Self-Improvement</text>
          <text x="248" y="180">— No Auto-Learning</text>
          <text x="96" y="224">— No Vector DB Engine</text>
          <text x="248" y="224">— No Project Brain</text>
          <text x="96" y="268">— No MetaHarness</text>
          <text x="248" y="268">— Siloed to 1 Editor</text>
          <text x="96" y="312">— No Hardware Swarms</text>
          <text x="248" y="312">— No AI Defense / QE</text>
        </g>

        <!-- CENTER ARROW -->
        <path d="M 340 178 L 382 178" stroke="url(#abArrowGrad)" stroke-width="4" stroke-linecap="round"/>
        <polygon points="380,170 394,178 380,186" fill="#34d399"/>
        <text x="364" y="160" text-anchor="middle" fill="#34d399" font-family="monospace" font-size="10" font-weight="700">+BRAIN</text>

        <!-- RIGHT SIDE (B): COMPLETE RUVNET HARNESS -->
        <rect x="402" y="12" width="546" height="332" rx="14" fill="#071a24" stroke="url(#abNextGenBorder)" stroke-width="2"/>
        <text x="420" y="36" fill="#34d399" font-family="monospace" font-size="10.5" font-weight="700" letter-spacing="0.06em">B · WITH RUVNET BRAIN (NEXT-GEN HARNESS)</text>
        <text x="420" y="55" fill="#ffffff" font-family="system-ui,sans-serif" font-size="14.5" font-weight="700">Everything Your AI Already Does + 8 Next-Gen Capability Modules</text>

        <!-- Same Core Box Kept 100% -->
        <rect x="418" y="68" width="514" height="48" rx="10" fill="#102942" stroke="#60a5fa" stroke-width="1.4"/>
        <text x="434" y="90" fill="#93c5fd" font-family="system-ui,sans-serif" font-size="12.5" font-weight="700">✓ 100% of Claude Code / Codex / Grok / Antigravity</text>
        <text x="434" y="106" fill="#cbd5e1" font-family="system-ui,sans-serif" font-size="10.8">Same editor, same workflow, zero lock-in — your AI stays the engine</text>

        <!-- 8 Glowing Next-Gen Capability Blocks (4x2 Grid) -->
        <text x="420" y="135" fill="#38bdf8" font-family="monospace" font-size="9.8" font-weight="700">+ 8 NEXT-GENERATION ARCHITECTURE MODULES SNAPPED IN AUTOMATICALLY:</text>

        <!-- Row 1 -->
        <g>
          <rect x="418" y="146" width="122" height="86" rx="10" fill="#0d262c" stroke="#34d399" stroke-width="1.3"/>
          <text x="430" y="170" fill="#34d399" font-size="17">🔁</text>
          <text x="430" y="192" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Recursive</text>
          <text x="430" y="206" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Self-Improve</text>
          <text x="430" y="222" fill="#6ee7b7" font-family="monospace" font-size="9">SONA + EWC++</text>
        </g>
        <g>
          <rect x="549" y="146" width="122" height="86" rx="10" fill="#0d2536" stroke="#38bdf8" stroke-width="1.3"/>
          <text x="561" y="170" fill="#38bdf8" font-size="17">⚡</text>
          <text x="561" y="192" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Automatic</text>
          <text x="561" y="206" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Learning</text>
          <text x="561" y="222" fill="#7dd3fc" font-family="monospace" font-size="9">Distills patterns</text>
        </g>
        <g>
          <rect x="680" y="146" width="122" height="86" rx="10" fill="#171e38" stroke="#818cf8" stroke-width="1.3"/>
          <text x="692" y="170" fill="#a5b4fc" font-size="17">🗄️</text>
          <text x="692" y="192" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Smart Vector</text>
          <text x="692" y="206" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">DBs On Disk</text>
          <text x="692" y="222" fill="#c7d2fe" font-family="monospace" font-size="9">RVF + RuLake</text>
        </g>
        <g>
          <rect x="811" y="146" width="121" height="86" rx="10" fill="#241b35" stroke="#c084fc" stroke-width="1.3"/>
          <text x="823" y="170" fill="#d8b4fe" font-size="17">🧠</text>
          <text x="823" y="192" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Living</text>
          <text x="823" y="206" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Project Brain</text>
          <text x="823" y="222" fill="#e9d5ff" font-family="monospace" font-size="9">AgentDB Memory</text>
        </g>

        <!-- Row 2 -->
        <g>
          <rect x="418" y="242" width="122" height="86" rx="10" fill="#261f12" stroke="#fbbf24" stroke-width="1.3"/>
          <text x="430" y="266" fill="#fbbf24" font-size="17">🧭</text>
          <text x="430" y="288" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">MetaHarness</text>
          <text x="430" y="302" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Smart Router</text>
          <text x="430" y="318" fill="#fde68a" font-family="monospace" font-size="9">3.5×–5× quota</text>
        </g>
        <g>
          <rect x="549" y="242" width="122" height="86" rx="10" fill="#0d262c" stroke="#2dd4bf" stroke-width="1.3"/>
          <text x="561" y="266" fill="#2dd4bf" font-size="17">🌐</text>
          <text x="561" y="288" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Cross-Platform</text>
          <text x="561" y="302" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Continuity</text>
          <text x="561" y="318" fill="#99f6e4" font-family="monospace" font-size="9">Claude·Codex·AGY</text>
        </g>
        <g>
          <rect x="680" y="242" width="122" height="86" rx="10" fill="#0d2536" stroke="#38bdf8" stroke-width="1.3"/>
          <text x="692" y="266" fill="#38bdf8" font-size="17">🐝</text>
          <text x="692" y="288" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Hardware-Sized</text>
          <text x="692" y="302" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">Ruflo Swarms</text>
          <text x="692" y="318" fill="#7dd3fc" font-family="monospace" font-size="9">4–10 safe agents</text>
        </g>
        <g>
          <rect x="811" y="242" width="121" height="86" rx="10" fill="#2a1622" stroke="#f472b6" stroke-width="1.3"/>
          <text x="823" y="266" fill="#f472b6" font-size="17">🛡️</text>
          <text x="823" y="288" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">AI Defense</text>
          <text x="823" y="302" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700">&amp; Agentic QE</text>
          <text x="823" y="318" fill="#fbcfe8" font-family="monospace" font-size="9">AIMDS + QA Gates</text>
        </g>
      </svg>
    `;

    const syncTopChip = (tierId) => {
      const proChip = document.getElementById('brain-proactivity');
      if (proChip) {
        proChip.textContent = `Proactivity: ${tierId === 'off' ? 'Off' : tierId === 'low' ? 'Low' : 'High'}`;
        proChip.dataset.tier = tierId;
        proChip.hidden = false;
      }
    };

    const selectTier = async (tierId) => {
      const t = TIERS[tierId];
      if (!t || activeTier === tierId) return;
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
        syncTopChip(activeTier);
        renderAll();
        setStatus('ok', `✓ Saved · ${t.label} live across all IDEs`);
        if (liveStateCache?.sections?.userSettings) {
          liveStateCache.sections.userSettings.values = { ...(liveStateCache.sections.userSettings.values || {}), advocacy: t.dialValue };
          liveStateCache.sections.userSettings.effectiveValues = { ...(liveStateCache.sections.userSettings.effectiveValues || {}), advocacy: t.dialValue };
          applyStateUpdate(liveStateCache);
        }
        void fetchLiveState({ force: true });
        if (typeof window !== 'undefined' && typeof window.RNBConsoleReload === 'function') {
          window.RNBConsoleReload();
        }
      } catch (e) {
        setStatus('err', `Could not save: ${e.message}`);
      }
    };

    const renderDial = () => {
      const t = TIERS[activeTier];
      const on = (id) => (activeTier === id ? ' is-on' : '');
      dialSvgHost.innerHTML = `
        <svg class="mc-dial-svg" viewBox="0 0 280 170" role="img" aria-label="Interactive Proactivity Dial set to ${t.label}">
          <defs>
            <linearGradient id="dialArcGrad" x1="0" y1="0" x2="1" y2="0">
              <stop class="mc-dial-grad-off" offset="0%"/>
              <stop class="mc-dial-grad-low" offset="50%"/>
              <stop class="mc-dial-grad-high" offset="100%"/>
            </linearGradient>
          </defs>
          <!-- Outer Track -->
          <path class="mc-dial-track" d="M 38 144 A 102 102 0 0 1 242 144" fill="none" stroke-width="16" stroke-linecap="round"/>
          <!-- Active Colored Arc -->
          <path class="mc-dial-arc" d="M 38 144 A 102 102 0 0 1 242 144" fill="none" stroke="url(#dialArcGrad)" stroke-width="10" stroke-linecap="round"/>
          <!-- Clickable Stop Nodes on the Dial -->
          <g class="mc-dial-stop${on('off')}" data-dial-stop="off">
            <circle cx="51" cy="96" r="${activeTier === 'off' ? 12 : 9}" stroke-width="2.5"/>
            <text x="16" y="76" font-size="12" font-weight="700">📖 Off</text>
          </g>
          <g class="mc-dial-stop${on('low')}" data-dial-stop="low">
            <circle cx="140" cy="42" r="${activeTier === 'low' ? 12 : 9}" stroke-width="2.5"/>
            <text x="140" y="21" text-anchor="middle" font-size="12" font-weight="700">💡 Low</text>
          </g>
          <g class="mc-dial-stop${on('high')}" data-dial-stop="high">
            <circle cx="229" cy="96" r="${activeTier === 'high' ? 13 : 9}" stroke-width="2.5"/>
            <text x="266" y="76" text-anchor="end" font-size="12" font-weight="700">🧭 High ★</text>
          </g>
          <!-- Animated Rotating Needle -->
          <g class="mc-dial-needle" style="transform:rotate(${t.angle}deg);">
            <polygon points="135,144 145,144 141.5,58 138.5,58"/>
            <circle class="mc-dial-hub" cx="140" cy="144" r="14" stroke-width="3.5"/>
            <circle class="mc-dial-pin" cx="140" cy="144" r="5"/>
          </g>
          <!-- Center Readout Label -->
          <text class="mc-dial-caption" x="140" y="168" text-anchor="middle" font-size="10.5" font-weight="700" letter-spacing="0.08em">${t.metaphor.toUpperCase()}</text>
        </svg>
      `;
      dialSvgHost.querySelectorAll('[data-dial-stop]').forEach((el) => {
        el.addEventListener('click', () => selectTier(el.getAttribute('data-dial-stop')));
      });

      pillBarHost.innerHTML = '';
      for (const id of ORDER) {
        const opt = TIERS[id];
        const isOn = id === activeTier;
        pillBarHost.appendChild(h('button', {
          type: 'button',
          class: `mc-coach-tier${isOn ? ' is-on' : ''}`,
          'data-proactivity-tier': id,
          'aria-pressed': isOn ? 'true' : 'false',
          onclick: () => selectTier(id),
        }, `${opt.icon} ${opt.label}${id === 'high' ? ' ★' : ''}`));
      }
    };

    const renderReadout = () => {
      const t = TIERS[activeTier];
      readoutHost.innerHTML = '';
      readoutHost.appendChild(
        h('div', { class: 'mc-coach-headline' },
          h('span', { class: 'mc-coach-icon', 'aria-hidden': 'true' }, t.icon),
          h('strong', { class: 'mc-coach-title' }, `${t.label} · ${t.metaphor}`),
          h('span', { class: 'mc-coach-badge mono' }, t.badge),
        ),
      );
      readoutHost.appendChild(h('div', { class: 'mc-coach-oneliner' }, t.oneLiner));
      readoutHost.appendChild(
        h('div', { class: 'mc-coach-chips' },
          ...t.chips.map((c) => h('span', { class: 'mc-coach-chip' }, c)),
        ),
      );
      readoutHost.appendChild(
        h('div', { class: 'mc-coach-example' },
          h('span', { class: 'mc-coach-example-k mono' }, 'In your editor:'),
          t.example,
        ),
      );
      readoutHost.appendChild(
        h('div', { class: 'mc-coach-actions' },
          h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm mc-coach-watch',
            'data-watch-video-btn': '1',
            onclick: () => (videoOpen ? closeVideoModal() : openVideoModal()),
          }, videoOpen ? '✕ Shrink explainer' : '▶ Watch explainer'),
          h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            'data-drill-tier': t.id,
            onclick: () => {
              detailsOpen = !detailsOpen;
              renderDetails();
              renderReadout();
            },
          }, detailsOpen ? 'Hide details ▴' : `How ${t.label} works ▾`),
          h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            'data-harness-compare-btn': '1',
            onclick: () => {
              compareOpen = !compareOpen;
              compareDrawer.hidden = !compareOpen;
              renderReadout();
            },
          }, compareOpen ? '📊 Hide Harness Comparison' : '📊 Why RuvNet Harness?'),
          h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm',
            onclick: () => speakText(t.george, `proactivity-dial-${t.id}`),
          }, '🔊 Hear George'),
        ),
      );
    };

    const renderDetails = () => {
      if (!detailsOpen) {
        detailsDrawer.hidden = true;
        detailsDrawer.innerHTML = '';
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
      detailsDrawer.innerHTML = '';
      detailsDrawer.appendChild(
        h('div', { class: 'mc-coach-detail-card' },
          h('div', { class: 'mc-coach-detail-lede' },
            h('div', { class: 'mc-coach-kicker is-accent mono' }, 'WHY PROACTIVE COACHING EXISTS · YOUR BUILT-IN SYSTEMS ARCHITECT'),
            h('div', { class: 'mc-coach-detail-title' }, 'Normally you’re on your own to know what exists, where it fits, and how to turn it on.'),
            h('div', { class: 'mc-coach-detail-copy' },
              'RuvNet has 50+ powerful capabilities that ship turned off by default. Instead of making you memorize hundreds of repos, Proactive Brain sits beside you like a senior Systems Architect and says: ',
              h('em', {}, '“Hey, this would be a great spot to drop in MetaHarness, or RuVector in RVF + WASM format, or Agentic QE — here’s why in plain English, how to wire it cleanly, and how to verify it’s working.”'),
            ),
          ),
          h('div', { class: 'mc-coach-detail-block' },
            h('div', { class: 'mc-coach-kicker is-cyan mono' }, 'WHAT PROACTIVE BRAIN WATCHES FOR (AUTOMATICALLY AS YOU CODE)'),
            h('div', { class: 'mc-coach-watch-grid' },
              ...WATCH_ITEMS.map(([signal, tool]) =>
                h('div', { class: 'mc-coach-watch-item' },
                  h('div', { class: 'mc-coach-watch-when' }, `When it sees: ${signal}`),
                  h('div', { class: 'mc-coach-watch-then' }, `→ Suggests ${tool}`),
                ),
              ),
            ),
          ),
          h('div', { class: 'mc-coach-about' },
            h('strong', {}, `About ${t.label} mode: `), t.whenToUse,
          ),
          h('div', { class: 'mc-coach-dos' },
            h('div', { class: 'mc-coach-do is-will' },
              h('div', { class: 'mc-coach-kicker is-green mono' }, '✓ WHAT IT WILL DO'),
              h('ul', {}, ...t.willDo.map((x) => h('li', {}, x))),
            ),
            h('div', { class: 'mc-coach-do is-never' },
              h('div', { class: 'mc-coach-kicker is-red mono' }, '✕ WHAT IT WILL NEVER DO'),
              h('ul', {}, ...t.neverDo.map((x) => h('li', {}, x))),
            ),
          ),
        ),
      );
    };

    let panel = null;
    let coachMeta = null;
    const coachMetaText = () => `Tier: ${TIERS[activeTier]?.label || 'High'} · Off / Low / High · Harness Comparison`;
    const renderAll = () => {
      // The active tier drives every accent through one attribute (see .mc-coach[data-tier] in CSS).
      if (panel) panel.dataset.tier = activeTier;
      // The collapsed drawer's summary names the LIVE tier (it used to freeze at its mount-time value).
      if (coachMeta) coachMeta.textContent = coachMetaText();
      renderDial();
      renderReadout();
      renderDetails();
    };

    syncTopChip(activeTier);
    renderAll();
    stateSyncListeners.add((st) => {
      const next = st?.sections?.userSettings?.effectiveValues?.advocacy ?? st?.sections?.userSettings?.values?.advocacy;
      if (next == null) return;
      const nextTier = toTier(next);
      if (nextTier !== activeTier) {
        activeTier = nextTier;
        syncTopChip(activeTier);
        renderAll();
        setStatus('ok', '✓ Live across Claude Code · Codex · Antigravity');
      }
    });

    panel = h('section', {
      id: 'rnb-proactivity-coach',
      class: 'mc-coach',
      'data-deck-tab': 'overview',
      'data-tier': activeTier,
    },
      h('div', { class: 'mc-coach-top' },
        h('div', {},
          h('p', { class: 'deck-eyebrow mc-coach-eyebrow' }, 'PROACTIVE CO-PILOT DIAL'),
          h('h3', { class: 'mc-coach-h' }, 'Click the dial to choose how actively RuvNet Brain helps you'),
        ),
        statusPill,
      ),
      h('div', { class: 'mc-coach-grid' },
        h('div', { class: 'mc-coach-dial-card' },
          dialSvgHost,
          pillBarHost,
        ),
        readoutHost,
        h('div', { class: 'mc-coach-video-col' },
          videoThumbCard,
          h('span', { class: 'mc-coach-video-hint mono' }, 'Click to expand & play'),
        ),
      ),
      videoDrawer,
      detailsDrawer,
      compareDrawer,
    );

    const coachWrap = h('details', {
      id: 'mc-proactivity-drawer',
      class: 'mc-sub-drawer',
      'data-deck-tab': 'overview',
    },
      h('summary', { class: 'mc-sub-summary' },
        h('span', { class: 'mc-sub-title' }, '🧭 Co-Pilot Proactivity Dial & 90s Explainer'),
        (coachMeta = h('span', { class: 'mc-sub-meta mono' }, coachMetaText())),
        h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')),
      h('div', { class: 'mc-sub-body' }, panel));

    const kpiRow = deck.querySelector('.deck-kpis, .deck-voice');
    if (kpiRow && kpiRow.parentNode) kpiRow.parentNode.insertBefore(coachWrap, kpiRow.nextSibling);
    else deck.appendChild(coachWrap);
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
    return `${parts.length ? parts.join(' · ') : 'Live local checks'} · Details ▾`;
  }

  async function mountProofOfLifeRadar() {
    const slot = document.getElementById('pol-radar');
    if (!slot) return;
    try {
      const [r, st] = await Promise.all([
        fetch('/api/proof-of-life'),
        fetchLiveState(),
      ]);
      if (!r.ok) { slot.textContent = ''; return; }
      const data = await r.json();
      const probs = Array.isArray(data.problems) ? data.problems : [];
      const ver = Array.isArray(data.verified) ? data.verified : [];
      const redCount = probs.filter((p) => p.severity === 'error' || p.severity === 'warn').length;
      if (probs.length === 0) {
        slot.classList.add('is-compact');
        slot.replaceChildren(
          h('details', { class: 'pol-compact' },
            h('summary', { class: 'pol-compact-sum' },
              h('span', { class: 'pol-status ok' }, `✓ All ${ver.length} live health checks passing`),
              h('span', { class: 'pol-stamp' }, formatProofStamp(ver, st || liveStateCache))),
            h('div', { class: 'pol-verified', style: 'margin-top:10px;' }, ver.map((v) =>
              h('span', { class: 'pol-v-chip' }, `✓ ${v.area}: ${v.text}`)))));
        return;
      }
      slot.classList.remove('is-compact');
      const nodes = [
        h('div', { class: 'pol-head' },
          h('strong', { class: 'pol-status warn' },
            `⚠ ${redCount || probs.length} ${(redCount || probs.length) === 1 ? 'thing needs' : 'things need'} attention`),
          h('span', { class: 'pol-stamp' }, `${ver.length} verified active · checked live`)),
        h('ul', { class: 'pol-list' }, probs.map((p) => {
          const actionBtns = [];
          if (p.fixable && p.id) {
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
                  btn.textContent = out.ok ? 'Fixed ✓' : 'Failed';
                  if (out.summary) btn.title = out.summary;
                  setTimeout(() => mountProofOfLifeRadar(), 1200);
                } catch {
                  btn.disabled = false;
                  btn.textContent = 'Shall I fix it?';
                }
              },
            }, 'Shall I fix it?'));
          }
          if (p.tab) {
            actionBtns.push(h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => applyTab(p.tab) }, 'Inspect →'));
          }
          return h('li', { class: `pol-item sev-${p.severity || 'warn'}` },
            h('div', { class: 'pol-item-body' },
              h('span', { class: 'pol-area' }, p.area),
              h('strong', {}, p.title),
              h('p', {}, p.detail)),
            h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' }, actionBtns));
        })),
      ];
      if (ver.length) {
        nodes.push(h('div', { class: 'pol-verified' }, ver.map((v) =>
          h('span', { class: 'pol-v-chip' }, `✓ ${v.area}: ${v.text}`))));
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
      const r = await fetch('/api/routing-windows');
      if (!r.ok) return;
      const data = await r.json();
      const d = data.decisions || {};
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
      const rw = d.runway || { allFrontierMult: 1, beforeVsAllFrontier: 1.3, afterVsAllFrontier: 2.8, afterVsBefore: 2.1 };
      const frontierDrop = Math.max(0, pBef.f - pAft.f);
      const days14 = Array.isArray(d.days14) ? d.days14 : [];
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
            cx: 60, cy: 60, r: rRad, fill: 'none', stroke: '#f0a830', 'stroke-width': 14,
            'stroke-dasharray': `${segF} ${circ}`, 'stroke-dashoffset': 0, transform: 'rotate(-90 60 60)',
          }) : null,
          segB > 0 ? svgEl('circle', {
            cx: 60, cy: 60, r: rRad, fill: 'none', stroke: '#5ad6ff', 'stroke-width': 14,
            'stroke-dasharray': `${segB} ${circ}`, 'stroke-dashoffset': -segF, transform: 'rotate(-90 60 60)',
          }) : null,
          segFa > 0 ? svgEl('circle', {
            cx: 60, cy: 60, r: rRad, fill: 'none', stroke: '#5fd38a', 'stroke-width': 14,
            'stroke-dasharray': `${segFa} ${circ}`, 'stroke-dashoffset': -(segF + segB), transform: 'rotate(-90 60 60)',
          }) : null,
          svgEl('text', { x: 60, y: 57, 'text-anchor': 'middle', fill: 'var(--ink)', 'font-size': 19, 'font-weight': 700, 'font-family': 'var(--mono)' }, `${p.b + p.fa}%`),
          svgEl('text', { x: 60, y: 72, 'text-anchor': 'middle', fill: 'var(--ink-2)', 'font-size': 9.5, 'font-family': 'var(--mono)' }, 'off-Frontier'));
        return h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);min-width:0;' },
          h('span', { style: 'font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, label),
          svg,
          h('strong', { style: 'font-size:13px;color:var(--ink);text-align:center;' }, accentText),
          h('span', { style: 'font-family:var(--mono);font-size:11px;color:var(--ink-2);text-align:center;' },
            `${p.f}% Frontier · ${p.b}% Balanced · ${p.fa}% Fast`),
          h('span', { style: 'font-size:11px;color:var(--ink-2);' }, sub));
      };

      const runwayBars = (() => {
        const maxMult = Math.max(3.5, rw.afterVsAllFrontier || 2.8);
        const rows = [
          { label: 'Parked on Frontier (100% Opus/Astra)', mult: 1.0, color: '#f0a830', note: '1.0× baseline · hits mid-week wall' },
          { label: `Your Earlier Mix (${pBef.f}% Frontier)`, mult: rw.beforeVsAllFrontier || 1.3, color: '#d99a4e', note: `${rw.beforeVsAllFrontier || 1.3}× capacity` },
          { label: `Live MetaHarness (${pAft.f}% Frontier · ${pAft.b + pAft.fa}% Balanced/Fast)`, mult: rw.afterVsAllFrontier || 2.8, color: '#5fd38a', note: `${rw.afterVsAllFrontier || 2.8}× more prompts · same quality` },
        ];
        return h('div', { style: 'display:grid;gap:10px;padding:14px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;' },
            h('span', { style: 'font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, 'SUBSCRIPTION RUNWAY · PROMPTS PER WEEKLY QUOTA'),
            h('span', { style: 'font-family:var(--mono);font-size:11px;color:#5fd38a;font-weight:700;' }, `${rw.afterVsAllFrontier}× vs all-Frontier · ${rw.afterVsBefore}× vs earlier mix`)),
          ...rows.map((row) => {
            const wPct = Math.min(100, Math.max(12, Math.round((row.mult / maxMult) * 100)));
            return h('div', { style: 'display:grid;gap:4px;' },
              h('div', { style: 'display:flex;justify-content:space-between;gap:8px;font-size:12px;' },
                h('span', { style: 'color:var(--ink);font-weight:600;' }, row.label),
                h('span', { style: 'font-family:var(--mono);color:var(--ink-2);' }, row.note)),
              h('div', { style: 'height:11px;border-radius:999px;background:var(--bg);border:1px solid var(--hair);overflow:hidden;' },
                h('div', { style: `width:${wPct}%;height:100%;background:${row.color};border-radius:999px;` })));
          }),
          h('p', { style: 'margin:2px 0 0;font-size:11.5px;color:var(--ink-2);' },
            'Weighted directly from your real routing log (Frontier = 5× quota, Balanced = 1×, Fast = 0.25×) while keeping 93–97% warm prompt cache intact.'));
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
        const barW = Math.max(12, Math.min(32, colW - 8));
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
          const tip = `${day.day}: ${day.total} prompts (${day.frontier} Frontier, ${day.balanced} Balanced, ${day.fast} Fast)`;
          const g = svgEl('g', {}, svgEl('title', {}, tip));
          if (hFa > 0.5) { y -= hFa; g.append(svgEl('rect', { x, y, width: barW, height: hFa, rx: 2, fill: '#5fd38a' })); }
          if (hB > 0.5) { y -= hB; g.append(svgEl('rect', { x, y, width: barW, height: hB, rx: 2, fill: '#5ad6ff' })); }
          if (hF > 0.5) { y -= hF; g.append(svgEl('rect', { x, y, width: barW, height: hF, rx: 2, fill: '#f0a830' })); }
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
      const tierColor = (t) => (t === 'frontier' ? '#f0a830' : t === 'fast' ? '#5fd38a' : '#5ad6ff');
      const modelsPanel = h('div', { style: 'display:grid;gap:8px;padding:14px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;' },
          h('span', { style: 'font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, 'TOP MODELS ALLOCATED (LAST 30 DAYS)'),
          h('span', { style: 'display:flex;gap:10px;font-family:var(--mono);font-size:11px;' },
            h('span', { style: 'color:#f0a830;' }, '● Frontier'),
            h('span', { style: 'color:#5ad6ff;' }, '● Balanced'),
            h('span', { style: 'color:#5fd38a;' }, '● Fast'))),
        ...topModels.map((m) => {
          const w = Math.max(4, Math.round((m.count / maxModelCount) * 100));
          return h('div', { style: 'display:grid;grid-template-columns:minmax(130px,170px) 1fr 56px;align-items:center;gap:10px;font-family:var(--mono);font-size:11.5px;' },
            h('span', { style: 'color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, m.model),
            h('div', { style: 'height:9px;border-radius:999px;background:var(--bg);border:1px solid var(--hair);overflow:hidden;' },
              h('div', { style: `width:${w}%;height:100%;background:${tierColor(m.tier)};border-radius:999px;` })),
            h('span', { style: 'text-align:right;color:var(--ink-2);' }, m.count.toLocaleString()));
        }));

      const georgeMH = `Here is your real MetaHarness before-and-after dashboard. In your earlier baseline window, ${pBef.f} percent of your ${pBef.tot.toLocaleString()} prompts went to heavy frontier models. Over the last four days with MetaHarness tuned, that dropped by ${frontierDrop} percentage points down to ${pAft.f} percent frontier, with ${pAft.b + pAft.fa} percent routed to balanced and fast models. That stretches your exact same AI subscription roughly ${rw.afterVsAllFrontier} times further than sitting on frontier, while hard architecture tasks still escalate automatically.`;

      const speakBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        onclick: () => {
          if (speakBtn.dataset.playing === '1') togglePauseSpeaking();
          else speakText(georgeMH, 'mh-story');
        },
      }, '🔊 Hear George explain your dashboard');
      const stopBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        hidden: true,
        onclick: () => stopSpeaking(),
      }, '■ Stop');
      speakListeners.add((st) => {
        const mine = st.speaking && st.key === 'mh-story';
        speakBtn.dataset.playing = mine ? '1' : '0';
        speakBtn.textContent = mine ? (st.paused ? '▶ Resume' : '⏸ Pause') : '🔊 Hear George explain your dashboard';
        stopBtn.hidden = !mine;
      });

      const box = h('div', { id: 'rnb-routing-truth', style: 'margin:14px 18px 18px;display:grid;gap:14px;' },
        // 1. Visual Before vs After Donut Comparison + Runway
        h('div', { class: 'batch-progress', style: 'margin:0;display:grid;gap:14px;' },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap;' },
            h('p', { class: 'deck-eyebrow', style: 'margin:0;' }, 'LIVE METAHARNESS VISUAL DASHBOARD · REAL LOG DATA'),
            h('a', { href: 'https://isovision.ai/ai-routing.html', target: '_blank', rel: 'noopener', style: 'font-size:12px;color:var(--cyan);font-weight:600;text-decoration:none;' }, 'Read full AI Routing Playbook ↗')),
          h('h3', { style: 'margin:0;font-size:1.12rem;color:var(--ink);' },
            `Before vs. After MetaHarness: −${frontierDrop} pts Frontier load · ${rw.afterVsAllFrontier}× subscription stretch`),
          // Side-by-side Before / Arrow / After visual
          h('div', { style: 'display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:12px;align-items:center;' },
            makeDonut('BEFORE · EARLIER BASELINE', `${pBef.tot.toLocaleString()} prompts (days 5–10)`, pBef, `${pBef.f}% heavy Frontier`),
            h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:4px;padding:6px 10px;' },
              h('span', { style: 'font-size:24px;color:#5fd38a;line-height:1;' }, '→'),
              h('span', { style: 'font-family:var(--mono);font-size:11px;font-weight:700;color:#5fd38a;white-space:nowrap;' }, `−${frontierDrop} pts`),
              h('span', { style: 'font-family:var(--mono);font-size:10.5px;color:var(--ink-2);white-space:nowrap;' }, `${rw.afterVsAllFrontier}× runway`)),
            makeDonut('AFTER · LIVE METAHARNESS', `${pAft.tot.toLocaleString()} prompts (last 4 days)`, pAft, `${pAft.b + pAft.fa}% Balanced & Fast`)),
          runwayBars,
          // 14-day stacked trend chart
          h('div', { style: 'display:grid;gap:8px;padding:14px;border-radius:12px;border:1px solid var(--hair);background:var(--surface);' },
            h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;' },
              h('span', { style: 'font-family:var(--mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);' }, '14-DAY MODEL ALLOCATION SHIFT (HOVER ANY DAY)'),
              h('div', { style: 'display:flex;gap:6px;align-items:center;' }, btnPct, btnVol)),
            chartSlot,
            h('div', { style: 'display:flex;gap:14px;flex-wrap:wrap;font-family:var(--mono);font-size:11px;color:var(--ink-2);' },
              h('span', { style: 'color:#f0a830;' }, '■ Frontier (Opus/Astra/Pro)'),
              h('span', { style: 'color:#5ad6ff;' }, '■ Balanced (Sonnet/Sol/Neon)'),
              h('span', { style: 'color:#5fd38a;' }, '■ Fast/Cheap (Haiku/Flash)'))),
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
              h('span', { class: 'kpi-sub' }, 'Since Jul 2026'))),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, speakBtn, stopBtn)),
        // 2. Two-Stage Architecture (Developer Seats vs Production Apps)
        h('div', { class: 'vs-grid' },
          h('div', { class: 'vs-card' },
            h('span', { class: 'vs-kicker' }, 'STAGE 1 · DEVELOPER SEATS (YOUR PREPAID SUBSCRIPTIONS)'),
            h('h3', { class: 'vs-title' }, 'Protect warm prompt cache & stop mid-week rate-limit walls'),
            h('p', { class: 'vs-plain' }, 'For interactive coding in Claude Code, Codex, and Antigravity, 93–97% of input tokens are warm cache reads. MetaHarness keeps you inside your active vendor’s warm cache on a balanced default and escalates only hard architecture/audits to a fresh frontier subagent — giving you 3.5×–5× more capacity from the same seat.'),
            h('div', { class: 'vs-ba' },
              h('div', { class: 'vs-ba-row vs-ba-old' }, h('b', {}, 'Before MetaHarness: '), 'Parked on Opus/Astra for file reads & git checks — burns 57%+ of quota on plumbing.'),
              h('div', { class: 'vs-ba-row vs-ba-new' }, h('b', {}, 'With Stage 1: '), 'Balanced default + warm cache + targeted frontier escalation = same quality, up to 5× output.'))),
          h('div', { class: 'vs-card' },
            h('span', { class: 'vs-kicker' }, 'STAGE 2 · YOUR PRODUCTION APPS (LIVE CUSTOMER TRAFFIC)'),
            h('h3', { class: 'vs-title' }, '5-tier dynamic ladder — cut API spend 60–80% with zero hardcoded models'),
            h('p', { class: 'vs-plain' }, 'Inside the apps you ship to customers, every request is independent. Stage 2 routes each inbound prompt across a 5-tier ladder (Local/On-device → Fast → Balanced → Frontier), automatically escalating only when confidence is low — so quality stays locked while API bills drop dramatically.'),
            h('div', { class: 'vs-ba' },
              h('div', { class: 'vs-ba-row vs-ba-old' }, h('b', {}, 'Before MetaHarness: '), 'Hardcoded single flagship model on every customer call — slow and expensive.'),
              h('div', { class: 'vs-ba-row vs-ba-new' }, h('b', {}, 'With Stage 2: '), 'Dynamic 5-tier routing + quality verification = 60–80% lower production spend.')))));

      body.before(box);

      // Update the card's header chips to live 7-day routing (and preserve against legacy renderSavings)
      const saveChips = document.getElementById('chips-savings');
      if (saveChips) {
        const applyLiveChips = () => {
          saveChips.replaceChildren(
            h('span', { class: 'chip tone-green' }, `${Number(d.d7 || 0).toLocaleString()} routes (7d)`),
            h('span', { class: 'chip tone-cyan' }, '2-stage live'));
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

    const georgeRupro = 'Cognitum ruPro is built as a fast native desktop workspace for experienced agentic engineers. RuvNet Brain is the free open-source companion that makes it effortless for newcomers. First, it teaches you all sixteen core ideas visually in plain English. Second, it runs completely offline with two hundred and ten local libraries and zero-server AgentDB memory that carries cleanly across Claude Code, Codex, and Antigravity. Third, you type what you want to build in plain English right below, and it hands you the exact ordered stack with a verify check and safe undo.';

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
    }, '■ Stop');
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
        fetch('/api/proof-of-life').then((r) => (r.ok ? r.json() : null)).catch(() => null),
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
        <text x="354" y="110" fill="#cfe6ff" font-family="system-ui,sans-serif" font-size="12.5">• Picks exact RuvNet tools (210 repos)</text>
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

    const panel = h('div', { id: 'rnb-rupro-companion', style: 'margin:0 0 16px;display:grid;gap:12px;' },
      diagramWrap,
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
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountCommandDeck, { once: true });
  } else {
    mountCommandDeck();
  }
})();
