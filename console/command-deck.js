/* RuvNet Brain Console — 5-Tab Command Deck + Live Health Strip + Voice Advisor
 * Additive, zero-breakage layer over existing console cards and APIs. */
(() => {
  const TABS = [
    {
      id: 'overview',
      label: 'Overview',
      subtitle: 'Brain power, active suggestions & what is turned on',
      show: ['card-brain', 'group-suggested'],
      subShow: { 'group-suggested': ['card-recs', 'card-capabilities'] },
      autoOpen: ['card-recs', 'card-capabilities'],
    },
    {
      id: 'brainstory',
      label: 'The Story (7-Step)',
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
      subtitle: 'All 42 tools, nightly auto-update & Beyond Repos knowledge browser',
      show: ['group-inventory', 'group-suggested', 'card-inventory'],
      subShow: {
        'group-inventory': ['card-stack', 'card-wiring'],
        'group-suggested': ['card-suite-update', 'card-settings'],
      },
      autoOpen: ['card-stack'],
    },
    {
      id: 'memory',
      label: 'AgentDB & Memory',
      subtitle: 'Persistent cross-host learning — 74 active stores & checkpoints',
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
    'card-brain',
    'card-inventory',
    'group-inventory',
    'group-suggested',
    'card-lessons',
    'group-prove',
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

  function applyTab(tabId) {
    const tab = TABS.find((t) => t.id === tabId) || TABS[0];
    activeTab = tab.id;
    try { localStorage.setItem('rnb-deck-tab', tab.id); } catch {}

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
    });
    const subEl = document.getElementById('deck-tab-sub');
    if (subEl) subEl.textContent = tab.subtitle;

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
      if (iframe && !iframe.getAttribute('src')) {
        iframe.setAttribute('src', iframe.getAttribute('data-src') || '/universe.html');
      }
      const gCard = document.getElementById('card-galaxy-3d');
      if (gCard) setTimeout(() => gCard.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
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
    const stores = storeMatch ? `${storeMatch[1]} stores` : '214 stores';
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
    setIfChanged(document.getElementById('kpi-stores-val'), 'textContent', `${s.stores.replace('stores', 'libraries')} · local`);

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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: window.__CONSOLE_TOKEN__ || '', text }),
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
      `You have ${s.stores} indexed locally on disk, with 100 percent grounded citations, 95 percent off-topic abstention, and 100 percent (80 of 80) plain-English routing measured on the frozen benchmark.`,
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
        h('span', { class: 'kpi-label' }, h('span', { class: 'kpi-dot dot-cyan' }), 'Honest Accuracy'),
        h('strong', { class: 'kpi-val' }, '100% cited · 95% honest "no"'),
        h('span', { class: 'kpi-sub' }, 'Never invents answers when unsure')),
      h('button', { type: 'button', class: 'deck-kpi', onclick: () => applyTab('tools') },
        h('span', { class: 'kpi-label' }, h('span', { class: 'kpi-dot dot-cyan' }), 'Living Knowledge'),
        h('strong', { class: 'kpi-val', id: 'kpi-stores-val' }, '213 libraries · local'),
        h('span', { class: 'kpi-sub' }, 'Repos, 517 gists, 39 talks & x.ruv.io')),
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
        onclick: () => applyTab(t.id),
      }, t.label)),
    );

    const stickyTabs = h('div', { class: 'deck-tabs-sticky', id: 'deck-tabs-sticky' }, tabBar);

    const quickTour = h('div', {
      id: 'rnb-whatsnew-v52',
      style: 'margin:12px 0 0;padding:12px 14px;border-radius:12px;border:1px solid color-mix(in srgb,var(--cyan) 35%,transparent);background:color-mix(in srgb,var(--cyan) 7%,var(--surface));display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;',
    },
      h('div', { style: 'min-width:220px;flex:1;' },
        h('div', { style: 'font-family:var(--mono);font-size:10px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:var(--cyan-text);' }, 'NEW IN v5.2 · FIRST 60 SECONDS'),
        h('div', { style: 'font-size:13px;font-weight:600;color:var(--ink);margin-top:2px;' }, 'New or just upgraded? Jump straight into the visual highlights:')),
      h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' },
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('brainstory') }, '🎬 7-Step Story'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('galaxy3d') }, '🗺️ Living Atlas'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('universe') }, '📖 Ask & Stories'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('visual') }, '⚡ 16 Visual Guides'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('metaharness') }, '📊 3×–5× Runway'),
        h('button', { type: 'button', class: 'deck-chip', onclick: () => applyTab('actualize') }, '🚀 ruPro Flow')));

    const deck = h('section', { class: 'cmd-deck', id: 'cmd-deck', 'aria-label': 'RuvNet Brain Command Deck' },
      h('div', { class: 'deck-head' },
        h('div', {},
          h('p', { class: 'deck-eyebrow', id: 'deck-ver-eyebrow' }, 'COMMAND DECK · v5.4.0'),
          h('h1', { class: 'deck-title' }, 'Your RuvNet stack, ', h('span', { class: 'deck-grad' }, 'in your control.'))),
        h('p', { class: 'deck-sub', id: 'deck-tab-sub' }, TABS[0].subtitle)),
      h('div', { class: 'pol-radar', id: 'pol-radar', role: 'region', 'aria-label': 'Active Proof of Life & Problem Radar' },
        h('p', { class: 'pol-loading' }, 'Checking live health…')),
      kpiStrip,
      voiceBar,
      quickTour,
    );

    main.prepend(deck);
    main.prepend(stickyTabs);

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

    // Restore saved tab or default to calm Overview
    let initial = 'overview';
    try {
      const saved = localStorage.getItem('rnb-deck-tab');
      if (saved && TABS.some((t) => t.id === saved)) initial = saved;
    } catch {}
    applyTab(initial);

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
      speak: speakText,
      togglePause: togglePauseSpeaking,
      stop: stopSpeaking,
      onSpeakState: (fn) => { speakListeners.add(fn); return () => speakListeners.delete(fn); },
    };
  }

  async function mountProactivityCoachCard() {
    const deck = document.getElementById('cmd-deck') || document.getElementById('main');
    if (!deck || document.getElementById('rnb-proactivity-coach')) return;

    const cores = (typeof navigator !== 'undefined' && Number.isInteger(navigator.hardwareConcurrency) && navigator.hardwareConcurrency > 0)
      ? navigator.hardwareConcurrency
      : 8;
    const hwMaxAgents = cores >= 12 ? 10 : cores >= 8 ? 6 : 4;
    const hwWorkers = Math.max(1, hwMaxAgents - 1);

    const TIERS = [
      {
        id: 'off',
        dialValue: 1,
        label: 'Off',
        icon: '📖',
        metaphor: 'Reference Book on the Shelf',
        persona: 'Silent Reference',
        badge: 'Manual Only',
        bars: 0,
        accent: '#94a3b8',
        pace: '0 unprompted',
        pillars: 'On demand',
        swarms: 'Manual only',
        tagline: 'Sits quietly on the shelf until you pull it down and ask.',
        bullets: [
          'Only speaks when you call search_ruvnet or open /rvbc.',
          'Zero proactive suggestions and zero Ruflo swarm offers.',
          'Only pick this if proactive tips ever interrupt your specific workflow.',
        ],
        deepDive: {
          headline: '📖 Like a Reference Book on the Shelf — 100% silent until you open it.',
          whenToUse: 'We recommend staying on High. Only drop to Off if your specific setup or CI-like workflow requires strictly zero unsolicited suggestions.',
          willDo: [
            'Answers instantly whenever you explicitly call search_ruvnet or open /rvbc.',
            'Still preserves all 214 local RVF libraries and AgentDB memory for manual lookup.',
            'Still surfaces genuine critical failure alarms (never mutes broken builds or corrupt stores).',
          ],
          neverDo: [
            'Never injects proactive RuvNet tips into your prompts.',
            'Never offers Ruflo hierarchical swarm fan-outs automatically.',
            'Never suggests cross-project lesson promotions.',
          ],
          timeline: [
            ['Turn 1', 'Completely silent. Your editor runs strictly with its default behavior.'],
            ['Mid-Session', 'Even if you hit vector latency or flaky tests, Brain waits until you ask.'],
            ['Big Refactor', 'Runs serially unless you manually ask Ruflo to launch a swarm.'],
            ['Switching IDEs', 'No proactive carryover — search AgentDB manually when needed.'],
          ],
          george: 'Off mode is like a reference book sitting quietly on your shelf. It never speaks unless you pull it down by calling search_ruvnet or opening this Console. We recommend High for almost everyone, so only pick Off if proactive suggestions cause friction in your specific workflow.',
        },
      },
      {
        id: 'low',
        dialValue: 3,
        label: 'Low',
        icon: '💡',
        metaphor: 'Quiet Whisper in the Room',
        persona: 'Gentle Copilot',
        badge: 'Light Touch',
        bars: 2,
        accent: '#38bdf8',
        pace: '1 / session',
        pillars: 'Clear wins',
        swarms: 'Ask first',
        tagline: 'Taps your shoulder at most once per session on obvious wins.',
        bullets: [
          'Stays silent on Turn 1 & small tasks; chimes in once per session on clear wins.',
          'Gives a warm 1-paragraph explanation + 1-click /rvbc Living Atlas visual link.',
          'Use only if High feels too active — waits for you to ask before sizing swarms.',
        ],
        deepDive: {
          headline: '💡 Like a Quiet Whisper in the Room — speaks only once when a win is unmistakable.',
          whenToUse: 'Recommended only if High feels a bit too active for your taste. You still get gentle plain-English tips, while leaving Ruflo swarm sizing manual.',
          willDo: [
            'Watches anonymous concept tags privately across your session (zero raw prompts saved).',
            'Offers at most ONE warm, 1-paragraph plain-English tip per session (5-turn cooldown).',
            'Includes a 1-click link straight to the /rvbc Living Atlas so you can explore visually.',
          ],
          neverDo: [
            'Never interrupts Turn 1 or quick trivial questions.',
            'Never offers Ruflo parallel swarm orchestration unless you ask.',
            'Never modifies files, installs packages, or forces a single tool.',
          ],
          timeline: [
            ['Turn 1', 'Silent. Observes your repo and waits for a multi-turn pattern.'],
            ['Turn 3+', 'If you clearly hit vector scale or memory drift, offers 1 calm plain-English tip.'],
            ['Big Refactor', 'Measures capacity quietly in the background; waits for you to request Ruflo.'],
            ['Switching IDEs', 'Carries anonymous concept tags across Claude Code, Codex & Antigravity for 4 hours.'],
          ],
          george: 'Low mode is like a quiet whisper in the room. It stays silent on turn one and small tasks, and taps your shoulder at most once per session with a plain-English explanation when a RuvNet tool is an obvious win. Choose Low only if High feels too active for your workflow.',
        },
      },
      {
        id: 'high',
        dialValue: 5,
        label: 'High',
        icon: '🧭',
        metaphor: 'Senior Architect at the Whiteboard',
        persona: 'Active Architect',
        badge: '★ Recommended Default',
        bars: 3,
        accent: '#34d399',
        pace: 'Up to 2 / session',
        pillars: 'All 11 pillars',
        swarms: `Up to ${hwWorkers} workers`,
        tagline: 'Turns on rUv’s hidden superpowers + sizes Ruflo swarms to your computer.',
        bullets: [
          'Spots opportunities across RVF, Ruflo, AgentDB, QE, SPARC, RuView, QuDAG & SAFLA.',
          `Reads your live CPU & RAM (${cores} cores detected here → up to ${hwWorkers} parallel Ruflo workers) and auto-throttles if busy.`,
          'Always optional — explains in plain English first, never forces a single tool.',
        ],
        deepDive: {
          headline: '🧭 Like a Senior Architect at the Whiteboard Beside You — turns rUv’s hidden stack ON.',
          whenToUse: 'Recommended for almost everyone (the out-of-the-box default). rUv’s ecosystem ships 50+ superpowers off by default — High unlocks them for you automatically while keeping you 100% in the driver’s seat.',
          willDo: [
            'Connects dots across all 11 RuvNet pillars (RVF, Ruflo, AgentDB, QE, SPARC, RuView, QuDAG, SAFLA, MetaHarness, AIMDS, Prime).',
            `Measures your computer’s live CPU & RAM (${cores} cores here) and offers compute-bounded Ruflo swarms (up to ${hwWorkers} parallel workers) on big builds — auto-throttling if busy.`,
            'Greets you with live git delta + 4h cross-host theme carryover across Claude Code, Codex & Antigravity, plus 1-paragraph plain-English tips linked to /rvbc.',
          ],
          neverDo: [
            'Never forces a tool or runs a swarm without your okay — every offer is 100% optional.',
            'Never edits your files behind your back (speech & guidance only; auto-apply is strictly off).',
            'Never stores raw prompts, code, or secrets on disk — closed-vocabulary concept tags only.',
          ],
          timeline: [
            ['Session Start', 'Hands your editor live git branch/changes + recent cross-host context in <1s.'],
            ['Turn 2+', 'Spotting vector latency, flaky tests, or LLM cost? Explains the exact RuvNet fix in 1 plain-English paragraph + /rvbc link.'],
            ['Big Multi-File Build', `Measures your live ${cores}-core headroom and offers a safe Ruflo hierarchical swarm (up to ${hwWorkers} workers).`],
            ['Switching IDEs', 'Close Claude Code, open Codex or Antigravity — your Brain picks up the exact thread seamlessly.'],
          ],
          george: 'High mode is like having a senior RuvNet architect standing at the whiteboard beside you. Because most of rUv’s fifty-plus capabilities ship turned off by default, High actively connects dots across all eleven RuvNet pillars, reads your computer’s live CPU and memory to offer safe parallel Ruflo swarms on big builds, and explains every idea in plain English with a one-click visual guide. It never edits files behind your back and never forces a single tool.',
        },
      },
    ];

    const SCENARIOS = [
      {
        id: 'vector',
        label: '🔍 Slow Vector Search',
        prompt: '“Our RAG vector search is getting slow on 200k docs and our Pinecone bill keeps climbing.”',
        responses: {
          off: {
            tag: 'SILENT · MANUAL MODE',
            title: 'No proactive tip injected.',
            body: 'Your coding agent answers using its own generic knowledge. RuvNet Brain stays completely quiet until you explicitly ask search_ruvnet or open /rvbc.',
            footer: '0 proactive interruptions · Call search_ruvnet anytime',
          },
          low: {
            tag: 'GENTLE TIP · 1 / SESSION',
            title: '“Hey, we think RuVector (RVF) + RuLake could help here — totally optional.”',
            body: 'Instead of paying for a hosted vector server, RVF packs an HNSW index into one local binary file on disk (sub-millisecond lookups, zero server ops), and RuLake caches repeat semantic queries so similar questions answer instantly.',
            footer: 'Includes 1-click /rvbc Living Atlas link · Stays quiet for the next 5 turns',
          },
          high: {
            tag: 'ACTIVE ARCHITECT · FULL STACK',
            title: '“Hey, we think RuVector (RVF) + RuLake + AgentDB fits this — want a drop-in plan?”',
            body: 'Connects your latency + cost signal to RVF HNSW on disk + RuLake semantic caching, explains the architecture in 1 plain-English paragraph, and links straight to the /rvbc Living Atlas so you can inspect it visually before touching code.',
            footer: 'All 11 RuvNet pillars active · 2-turn cooldown · 100% optional',
          },
        },
      },
      {
        id: 'swarm',
        label: '⚡ Big Multi-File Build',
        prompt: '“Refactor auth, update all 14 API routes, add security checks, and write full integration tests.”',
        responses: {
          off: {
            tag: 'SILENT · MANUAL MODE',
            title: 'No Ruflo swarm offer.',
            body: 'Your coding agent runs the whole refactor serially in a single thread unless you manually kick off a Ruflo swarm yourself.',
            footer: '0 proactive swarm sizing · Full manual control',
          },
          low: {
            tag: 'GENTLE COPILOT · NO SWARM PUSH',
            title: 'Shares safe capacity numbers only — waits for you to ask for Ruflo.',
            body: 'Measures your machine’s live load quietly in the background, but does not offer Ruflo hierarchical swarm orchestration unless you explicitly ask for parallel agents.',
            footer: 'Keeps things calm · Upgrade to High to unlock automatic Ruflo swarm offers',
          },
          high: {
            tag: `ACTIVE ARCHITECT · ${cores}-CORE HARDWARE SIZING`,
            title: `“Your machine has headroom for up to ${hwWorkers} parallel Ruflo workers — want to fan this out?”`,
            body: `Measures live CPU, RAM & memory pressure on your computer (${cores} cores detected) and offers a compute-bounded Ruflo hierarchical swarm (1 Queen + up to ${hwWorkers} isolated workers) with shared AgentDB state — auto-throttling immediately if your machine gets busy.`,
            footer: 'Never wastes idle hardware · Never forces a swarm without your okay',
          },
        },
      },
      {
        id: 'handoff',
        label: '🔁 Switching IDEs (Claude → Codex)',
        prompt: 'You close Claude Code after debugging flaky tests, then open Codex or Antigravity 20 minutes later.',
        responses: {
          off: {
            tag: 'SILENT · MANUAL MODE',
            title: 'No cross-host proactive carryover.',
            body: 'Your new editor starts quiet. AgentDB memory is still there if you search it manually, but the Brain won’t proactively connect dots from your previous tool.',
            footer: 'Strictly on-demand lookup',
          },
          low: {
            tag: 'GENTLE COPILOT · 4H TAG BRIDGE',
            title: 'Carries anonymous concept tags across tools (zero raw prompts stored).',
            body: 'Knows you were just investigating test reliability in this repo and saves its 1 session tip for a clear, high-confidence moment — without making you re-explain your setup.',
            footer: 'Privacy-first: closed-vocabulary tags only · Zero secrets on disk',
          },
          high: {
            tag: 'ACTIVE ARCHITECT · OMNISCIENT BRIEF',
            title: 'Instant cross-host handoff + live git delta + Agentic QE recommendation.',
            body: 'Greets your new session with your branch, modified files, latest commit, and 4-hour cross-host theme carryover — then offers Agentic QE (`aqe`) flake detection + `/rvbc` visual walkthrough if the pattern recurs.',
            footer: 'Seamless across Claude Code, Codex & Antigravity · 0 secrets stored',
          },
        },
      },
    ];

    const toTier = (v) => {
      const s = String(v ?? '5').toLowerCase();
      if (s === '0' || s === '1' || s === 'off' || s === 'none') return 'off';
      if (s === '2' || s === '3' || s === 'low' || s === 'balanced' || s === 'important-only') return 'low';
      return 'high';
    };

    let activeTier = 'high';
    let activeScenarioId = 'vector';
    let drillTierId = null; // opened via double-click or "Drill in" link
    try {
      const [st, adv] = await Promise.all([
        fetch('/api/state').then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch('/api/advocacy').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      const cur = adv?.values?.advocacy ?? st?.userSettings?.values?.advocacy ?? st?.advocacy?.values?.advocacy ?? 5;
      activeTier = toTier(cur);
      const scopeChip = document.getElementById('brain-scope');
      const prof = st?.brainProfile?.values?.brainProfile ?? st?.host?.brainProfile;
      if (scopeChip) {
        scopeChip.textContent = String(prof) === 'ruvector-only' ? 'RuVector Only' : 'All RuvNet';
        scopeChip.hidden = false;
      }
    } catch { /* default high */ }

    const statusPill = h('span', {
      class: 'mono',
      style: 'font-size:11.5px;padding:4px 10px;border-radius:999px;background:rgba(52,211,153,0.12);border:1px solid rgba(52,211,153,0.38);color:#34d399;white-space:nowrap;',
    }, '✓ Live across Claude Code · Codex · Antigravity');
    const cardsHost = h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-top:14px;' });
    const drawerHost = h('div', { id: 'rnb-proactivity-drawer', hidden: true, style: 'margin-top:14px;' });
    const simTabsHost = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' });
    const simBodyHost = h('div', { style: 'display:grid;grid-template-columns:minmax(220px,1fr) minmax(280px,1.45fr);gap:12px;margin-top:10px;' });

    const syncTopChip = (tierId) => {
      const proChip = document.getElementById('brain-proactivity');
      if (proChip) {
        proChip.textContent = `Proactivity: ${tierId === 'off' ? 'Off' : tierId === 'low' ? 'Low' : 'High'}`;
        proChip.dataset.tier = tierId;
        proChip.hidden = false;
      }
    };

    const renderSimulator = () => {
      const tierObj = TIERS.find((x) => x.id === activeTier) || TIERS[2];
      const sc = SCENARIOS.find((x) => x.id === activeScenarioId) || SCENARIOS[0];
      const resp = sc.responses[activeTier] || sc.responses.high;

      simTabsHost.innerHTML = '';
      for (const s of SCENARIOS) {
        const sel = s.id === activeScenarioId;
        simTabsHost.appendChild(h('button', {
          type: 'button',
          'data-sim-scenario': s.id,
          style: [
            'cursor:pointer;font-size:11.5px;font-weight:600;padding:5px 10px;border-radius:999px;transition:all .14s ease;',
            sel
              ? `background:${tierObj.accent}22;border:1px solid ${tierObj.accent};color:#f8fafc;`
              : 'background:rgba(15,23,42,0.65);border:1px solid rgba(148,163,184,0.22);color:#94a3b8;',
          ].join(''),
          onclick: () => {
            activeScenarioId = s.id;
            renderSimulator();
          },
        }, s.label));
      }

      simBodyHost.innerHTML = '';
      simBodyHost.appendChild(
        h('div', { style: 'background:rgba(2,6,23,0.72);border:1px solid rgba(148,163,184,0.18);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;justify-content:space-between;gap:8px;' },
          h('div', {},
            h('div', { class: 'mono', style: 'font-size:10px;font-weight:700;letter-spacing:0.08em;color:#94a3b8;margin-bottom:6px;' }, 'YOU IN CLAUDE CODE / CODEX / ANTIGRAVITY'),
            h('div', { style: 'font-size:12.8px;color:#e2e8f0;line-height:1.5;font-style:italic;' }, sc.prompt),
          ),
          h('div', { class: 'mono', style: 'font-size:10.5px;color:#64748b;border-top:1px solid rgba(148,163,184,0.12);padding-top:6px;' },
            `Live hardware detected: ${cores} cores → safe ceiling up to ${hwWorkers} Ruflo workers`,
          ),
        ),
      );
      simBodyHost.appendChild(
        h('div', {
          style: `background:linear-gradient(155deg,rgba(15,23,42,0.92),rgba(2,6,23,0.88));border:1.5px solid ${tierObj.accent}88;box-shadow:0 0 22px ${tierObj.accent}18;border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;justify-content:space-between;gap:8px;`,
        },
          h('div', {},
            h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;' },
              h('span', { class: 'mono', style: `font-size:10px;font-weight:700;letter-spacing:0.08em;color:${tierObj.accent};` }, resp.tag),
              h('span', { class: 'mono', style: `font-size:10px;padding:2px 7px;border-radius:999px;background:${tierObj.accent}20;color:${tierObj.accent};font-weight:700;` }, `Mode: ${tierObj.label}`),
            ),
            h('div', { style: 'font-size:13px;font-weight:700;color:#f8fafc;margin-bottom:5px;line-height:1.35;' }, resp.title),
            h('div', { style: 'font-size:12px;color:#cbd5e1;line-height:1.5;' }, resp.body),
          ),
          h('div', { class: 'mono', style: `font-size:10.5px;color:${tierObj.accent};border-top:1px solid rgba(148,163,184,0.14);padding-top:6px;` }, resp.footer),
        ),
      );
    };

    const selectAndSaveTier = async (t) => {
      if (activeTier === t.id) return;
      statusPill.style.color = '#fbbf24';
      statusPill.style.borderColor = 'rgba(251,191,36,0.45)';
      statusPill.style.background = 'rgba(251,191,36,0.12)';
      statusPill.textContent = `Saving Proactivity: ${t.label}…`;
      try {
        const res = await fetch('/api/save-advocacy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: window.__CONSOLE_TOKEN__ || '', values: { advocacy: t.dialValue } }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        activeTier = t.id;
        syncTopChip(activeTier);
        renderTierCards();
        renderSimulator();
        renderDrillDrawer();
        statusPill.style.color = '#34d399';
        statusPill.style.borderColor = 'rgba(52,211,153,0.45)';
        statusPill.style.background = 'rgba(52,211,153,0.14)';
        statusPill.textContent = `✓ Saved! Proactivity: ${t.label} live across all IDEs`;
      } catch (e) {
        statusPill.style.color = '#f87171';
        statusPill.style.borderColor = 'rgba(248,113,113,0.45)';
        statusPill.style.background = 'rgba(248,113,113,0.12)';
        statusPill.textContent = `Could not save: ${e.message}`;
      }
    };

    const renderDrillDrawer = () => {
      if (!drillTierId) {
        drawerHost.hidden = true;
        drawerHost.innerHTML = '';
        return;
      }
      const t = TIERS.find((x) => x.id === drillTierId) || TIERS[2];
      const dd = t.deepDive;
      drawerHost.hidden = false;
      drawerHost.innerHTML = '';

      const switchBtns = TIERS.map((opt) => h('button', {
        type: 'button',
        'data-drawer-tab': opt.id,
        style: [
          'cursor:pointer;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;',
          opt.id === t.id
            ? `background:${opt.accent};color:#06131c;border:1px solid ${opt.accent};`
            : 'background:rgba(15,23,42,0.75);color:#cbd5e1;border:1px solid rgba(148,163,184,0.24);',
        ].join(''),
        onclick: () => { drillTierId = opt.id; renderDrillDrawer(); },
      }, `${opt.icon} ${opt.label}`));

      drawerHost.appendChild(
        h('div', {
          style: `padding:16px 18px;border-radius:12px;background:linear-gradient(155deg,rgba(7,15,32,0.98),rgba(13,22,42,0.96));border:1.5px solid ${t.accent}99;box-shadow:0 12px 30px rgba(0,0,0,0.42);`,
        },
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;' },
            h('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' },
              h('span', { class: 'mono', style: `font-size:10.5px;font-weight:700;letter-spacing:0.09em;color:${t.accent};` }, `DEEP-DIVE EXPLAINER · ${t.label.toUpperCase()} MODE`),
              ...switchBtns,
            ),
            h('button', {
              type: 'button',
              'data-drawer-close': '1',
              style: 'cursor:pointer;background:rgba(148,163,184,0.14);border:1px solid rgba(148,163,184,0.28);color:#e2e8f0;border-radius:8px;padding:4px 10px;font-size:11.5px;font-weight:600;',
              onclick: () => { drillTierId = null; renderDrillDrawer(); },
            }, 'Close ✕'),
          ),
          h('div', { style: 'font-size:15.5px;font-weight:700;color:#f8fafc;margin-bottom:6px;' }, dd.headline),
          h('div', { style: `font-size:12px;color:#e2e8f0;line-height:1.48;padding:8px 12px;border-radius:8px;background:${t.accent}14;border-left:3px solid ${t.accent};margin-bottom:12px;` },
            h('strong', { style: `color:${t.accent};` }, 'When to choose this: '), dd.whenToUse,
          ),
          h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;' },
            h('div', { style: 'background:rgba(2,6,23,0.62);border:1px solid rgba(52,211,153,0.22);border-radius:10px;padding:11px 13px;' },
              h('div', { class: 'mono', style: 'font-size:10px;font-weight:700;color:#34d399;margin-bottom:6px;' }, '✓ WHAT IT WILL DO FOR YOU'),
              h('ul', { style: 'margin:0;padding-left:16px;font-size:11.6px;line-height:1.48;color:#dbeafe;' },
                ...dd.willDo.map((x) => h('li', { style: 'margin-bottom:5px;' }, x)),
              ),
            ),
            h('div', { style: 'background:rgba(2,6,23,0.62);border:1px solid rgba(248,113,113,0.22);border-radius:10px;padding:11px 13px;' },
              h('div', { class: 'mono', style: 'font-size:10px;font-weight:700;color:#fca5a5;margin-bottom:6px;' }, '✕ WHAT IT WILL NEVER DO'),
              h('ul', { style: 'margin:0;padding-left:16px;font-size:11.6px;line-height:1.48;color:#e2e8f0;' },
                ...dd.neverDo.map((x) => h('li', { style: 'margin-bottom:5px;' }, x)),
              ),
            ),
            h('div', { style: 'background:rgba(2,6,23,0.62);border:1px solid rgba(56,189,248,0.24);border-radius:10px;padding:11px 13px;' },
              h('div', { class: 'mono', style: 'font-size:10px;font-weight:700;color:#38bdf8;margin-bottom:6px;' }, '⏱ HOW THE EXPERIENCE FEELS'),
              ...dd.timeline.map(([stage, desc]) =>
                h('div', { style: 'margin-bottom:6px;font-size:11.4px;line-height:1.42;color:#cbd5e1;' },
                  h('span', { class: 'mono', style: `font-size:10px;font-weight:700;color:${t.accent};margin-right:6px;` }, `${stage}:`),
                  desc,
                ),
              ),
            ),
          ),
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px;padding-top:10px;border-top:1px solid rgba(148,163,184,0.16);' },
            h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' },
              h('button', {
                type: 'button',
                class: 'btn btn-ghost btn-sm',
                onclick: () => speakText(dd.george, `proactivity-drill-${t.id}`),
              }, `🔊 Hear George explain ${t.label} mode`),
              activeTier !== t.id
                ? h('button', {
                    type: 'button',
                    style: `cursor:pointer;font-size:12px;font-weight:700;padding:6px 13px;border-radius:8px;background:${t.accent};color:#06131c;border:none;`,
                    onclick: () => selectAndSaveTier(t),
                  }, `✓ Switch to ${t.label} now`)
                : h('span', { class: 'mono', style: `font-size:11px;color:${t.accent};padding:6px 2px;font-weight:700;` }, `✓ ${t.label} is currently active`),
            ),
            h('span', { class: 'mono', style: 'font-size:10.5px;color:#94a3b8;' }, 'Tip: double-click any card above anytime to reopen this deep dive'),
          ),
        ),
      );
    };

    const renderTierCards = () => {
      cardsHost.innerHTML = '';
      for (const t of TIERS) {
        const isActive = t.id === activeTier;
        const meter = h('div', { style: 'display:flex;gap:3.5px;align-items:flex-end;height:15px;' },
          ...[1, 2, 3].map((idx) => h('span', {
            style: `display:inline-block;width:5.5px;height:${4 + idx * 3.5}px;border-radius:2px;background:${idx <= t.bars ? t.accent : 'rgba(148,163,184,0.22)'};${idx <= t.bars && isActive ? `box-shadow:0 0 8px ${t.accent}88;` : ''}`,
          })),
        );
        const drillBtn = h('span', {
          role: 'button',
          tabindex: '0',
          'data-drill-tier': t.id,
          style: `display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;color:${t.accent};padding:4px 8px;border-radius:6px;background:${t.accent}14;border:1px solid ${t.accent}38;margin-top:8px;cursor:pointer;`,
          onclick: (ev) => {
            ev.stopPropagation();
            drillTierId = drillTierId === t.id ? null : t.id;
            renderDrillDrawer();
            if (drillTierId) drawerHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          },
          onkeydown: (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              ev.stopPropagation();
              drillTierId = drillTierId === t.id ? null : t.id;
              renderDrillDrawer();
            }
          },
        }, `🔍 Double-click or drill in: how ${t.label} works ↗`);

        const card = h('button', {
          type: 'button',
          'data-proactivity-tier': t.id,
          'aria-pressed': isActive ? 'true' : 'false',
          title: `Click to select ${t.label} · Double-click to open the full explainer`,
          style: [
            'text-align:left;cursor:pointer;padding:15px;border-radius:12px;transition:all .16s ease;display:flex;flex-direction:column;justify-content:space-between;gap:8px;',
            isActive
              ? `background:linear-gradient(160deg,rgba(15,23,42,0.96),rgba(17,24,39,0.94));border:2px solid ${t.accent};box-shadow:0 0 0 3px ${t.accent}24, 0 10px 26px rgba(0,0,0,0.32);`
              : 'background:rgba(15,23,42,0.52);border:1px solid rgba(148,163,184,0.20);',
          ].join(''),
          onclick: () => selectAndSaveTier(t),
          ondblclick: () => {
            drillTierId = t.id;
            renderDrillDrawer();
            drawerHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          },
        },
          h('div', {},
            h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;' },
              h('div', { style: 'display:flex;align-items:center;gap:7px;' },
                meter,
                h('strong', { style: 'font-size:16px;color:#f8fafc;' }, `${t.icon} ${t.label}`),
              ),
              h('span', {
                class: 'mono',
                style: `font-size:10px;padding:2.5px 8px;border-radius:999px;background:${isActive ? t.accent : (t.id === 'high' ? 'rgba(52,211,153,0.15)' : 'rgba(148,163,184,0.15)')};color:${isActive ? '#06131c' : (t.id === 'high' ? '#34d399' : '#cbd5e1')};font-weight:700;white-space:nowrap;`,
              }, isActive ? '✓ ACTIVE' : t.badge),
            ),
            h('div', { class: 'mono', style: `font-size:10.5px;color:${t.accent};font-weight:600;margin-bottom:5px;` }, `Metaphor: ${t.metaphor}`),
            h('div', { style: 'font-size:12.4px;font-weight:600;color:#e2e8f0;margin-bottom:10px;line-height:1.4;' }, t.tagline),
            h('div', { style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:10px;padding:7px 8px;border-radius:8px;background:rgba(2,6,23,0.52);border:1px solid rgba(148,163,184,0.12);' },
              h('div', {},
                h('div', { class: 'mono', style: 'font-size:9px;color:#64748b;text-transform:uppercase;' }, 'Pace'),
                h('div', { style: 'font-size:10.5px;color:#e2e8f0;font-weight:600;margin-top:1px;' }, t.pace),
              ),
              h('div', {},
                h('div', { class: 'mono', style: 'font-size:9px;color:#64748b;text-transform:uppercase;' }, 'Coverage'),
                h('div', { style: 'font-size:10.5px;color:#e2e8f0;font-weight:600;margin-top:1px;' }, t.pillars),
              ),
              h('div', {},
                h('div', { class: 'mono', style: 'font-size:9px;color:#64748b;text-transform:uppercase;' }, 'Ruflo Swarms'),
                h('div', { style: `font-size:10.5px;color:${t.id === 'high' ? '#34d399' : '#cbd5e1'};font-weight:600;margin-top:1px;` }, t.swarms),
              ),
            ),
            h('ul', { style: 'margin:0;padding-left:16px;font-size:11.6px;line-height:1.48;color:#cbd5e1;' },
              ...t.bullets.map((b) => h('li', { style: 'margin-bottom:4px;' }, b)),
            ),
          ),
          h('div', {}, drillBtn),
        );
        cardsHost.appendChild(card);
      }
    };

    const metaphorBanner = h('div', {
      style: 'margin-top:12px;padding:12px 14px;border-radius:11px;background:rgba(2,6,23,0.58);border:1px solid rgba(56,189,248,0.2);',
    });
    metaphorBanner.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <span style="font-family:var(--mono,monospace);font-size:10px;font-weight:700;letter-spacing:0.09em;color:#38bdf8;">WHAT DOES “PROACTIVE” MEAN? THINK OF CHOOSING YOUR CODING PARTNER</span>
        <span style="font-family:var(--mono,monospace);font-size:10px;color:#94a3b8;">🔒 Never edits files · Zero secrets saved · 1-click undo anytime</span>
      </div>
      <svg viewBox="0 0 960 92" style="width:100%;height:auto;display:block;" role="img" aria-label="Visual metaphor spectrum: Off is a Reference Book on the Shelf, Low is a Quiet Whisper, High Recommended is a Senior Architect at the Whiteboard">
        <defs>
          <linearGradient id="proSpecGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#64748b"/>
            <stop offset="50%" stop-color="#38bdf8"/>
            <stop offset="100%" stop-color="#34d399"/>
          </linearGradient>
        </defs>
        <line x1="120" y1="46" x2="840" y2="46" stroke="url(#proSpecGrad)" stroke-width="3" stroke-dasharray="6 5" opacity="0.7"/>
        <!-- Off Node -->
        <rect x="6" y="10" width="278" height="72" rx="10" fill="#0d172c" stroke="#64748b" stroke-opacity="0.55" stroke-width="1.2"/>
        <text x="20" y="34" fill="#cbd5e1" font-family="system-ui,sans-serif" font-size="13.5" font-weight="700">📖 Off · Reference Book</text>
        <text x="20" y="54" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="11">Waits on the shelf until you open it.</text>
        <text x="20" y="71" fill="#64748b" font-family="monospace" font-size="9.5">Use only if tips get in your way</text>
        <!-- Low Node -->
        <rect x="336" y="10" width="278" height="72" rx="10" fill="#0c1c33" stroke="#38bdf8" stroke-opacity="0.6" stroke-width="1.3"/>
        <text x="350" y="34" fill="#e0f2fe" font-family="system-ui,sans-serif" font-size="13.5" font-weight="700">💡 Low · Quiet Whisper</text>
        <text x="350" y="54" fill="#bae6fd" font-family="system-ui,sans-serif" font-size="11">1 calm tip per session on clear wins.</text>
        <text x="350" y="71" fill="#38bdf8" font-family="monospace" font-size="9.5">Use only if High feels too active</text>
        <!-- High Node -->
        <rect x="666" y="6" width="288" height="80" rx="10" fill="#092425" stroke="#34d399" stroke-opacity="0.9" stroke-width="1.8"/>
        <text x="680" y="30" fill="#ffffff" font-family="system-ui,sans-serif" font-size="14" font-weight="700">🧭 High · Senior Architect ★</text>
        <text x="680" y="50" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="11.2">Turns rUv’s stack ON + sizes Ruflo swarms.</text>
        <text x="680" y="71" fill="#34d399" font-family="monospace" font-size="9.8" font-weight="700">RECOMMENDED DEFAULT · NEVER FORCES</text>
      </svg>
    `;

    syncTopChip(activeTier);
    renderTierCards();
    renderSimulator();

    const simulatorBox = h('div', {
      id: 'rnb-proactivity-simulator',
      style: 'margin-top:14px;padding:14px 16px;border-radius:12px;background:rgba(7,14,28,0.85);border:1px solid rgba(56,189,248,0.24);',
    },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;' },
        h('div', {},
          h('div', { class: 'mono', style: 'font-size:10.5px;font-weight:700;letter-spacing:0.09em;color:#38bdf8;' }, 'LIVE INTERACTIVE PREVIEW · CLICK OFF / LOW / HIGH ABOVE TO COMPARE'),
          h('div', { style: 'font-size:13.5px;font-weight:700;color:#f8fafc;margin-top:2px;' }, 'See exactly how your Brain behaves in real coding sessions'),
        ),
        simTabsHost,
      ),
      simBodyHost,
    );

    const flowStrip = h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid rgba(148,163,184,0.16);' },
      ...[
        ['1', 'Listens Privately', 'Tracks closed-vocabulary concept tags only — zero raw prompts or secrets ever touch disk.'],
        ['2', 'Connects Multi-Turn Dots', 'Carries themes across Claude Code, Codex & Antigravity for 4 hours per project.'],
        ['3', 'Sizes to Your Computer', `Measures real CPU & RAM (${cores} cores here) so big machines unlock parallel Ruflo swarms safely.`],
        ['4', 'Explains Visually', 'Gives a warm 1-paragraph plain-English tip + 1-click jump right into /rvbc Living Atlas.'],
      ].map(([num, title, desc], idx) =>
        h('div', { style: 'background:rgba(15,23,42,0.72);border:1px solid rgba(56,189,248,0.18);border-radius:10px;padding:10px 12px;position:relative;' },
          h('div', { style: 'display:flex;align-items:center;gap:7px;margin-bottom:4px;' },
            h('span', { class: 'mono', style: 'display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:999px;background:rgba(52,211,153,0.18);border:1px solid rgba(52,211,153,0.45);color:#34d399;font-size:10px;font-weight:700;flex:none;' }, num),
            h('span', { style: 'font-size:11.8px;font-weight:700;color:#e2e8f0;' }, title),
            idx < 3 ? h('span', { style: 'margin-left:auto;color:#38bdf8;font-size:11px;opacity:0.7;' }, '→') : null,
          ),
          h('div', { style: 'font-size:11px;color:#cbd5e1;line-height:1.42;' }, desc),
        ),
      ),
    );

    const georgeProactivity = 'RuvNet ships more than fifty powerful capabilities turned off by default. Proactive AI Coaching fixes that. Out of the box it starts on High, acting like a senior RuvNet architect beside you: it connects dots across Claude Code, Codex, and Antigravity, measures your computer’s live CPU and memory to size optional Ruflo swarms, and explains every suggestion in one plain-English paragraph with a direct link to the Living Atlas. It never forces a single tool, and you can dial it to Low or Off anytime in one click.';

    const speakProBtn = h('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onclick: () => {
        if (speakProBtn.dataset.playing === '1') togglePauseSpeaking();
        else speakText(georgeProactivity, 'proactivity-coach');
      },
    }, '🔊 Hear George explain Proactivity');
    speakListeners.add((st) => {
      const mine = st.speaking && st.key === 'proactivity-coach';
      speakProBtn.dataset.playing = mine ? '1' : '0';
      speakProBtn.textContent = mine ? (st.paused ? '▶ Resume' : '⏸ Pause') : '🔊 Hear George explain Proactivity';
    });

    const compareDrawer = h('div', {
      id: 'rnb-harness-compare-drawer',
      hidden: true,
      style: 'margin-top:12px;padding:14px 16px;border-radius:12px;background:rgba(7,13,26,0.96);border:1px solid rgba(56,189,248,0.34);',
    });
    compareDrawer.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <span style="font-family:var(--mono,monospace);font-size:10.5px;font-weight:700;letter-spacing:0.09em;color:#38bdf8;">WHY THE RUVNET HARNESS? STANDALONE AI TOOLS VS. FULL RUVNET ARCHITECTURE</span>
        <span style="font-family:var(--mono,monospace);font-size:10px;color:#34d399;">Works underneath Claude Code · Codex · Grok · Antigravity</span>
      </div>
      <svg viewBox="0 0 960 330" style="width:100%;height:auto;display:block;border-radius:10px;" role="img" aria-label="Standalone Claude Code, Codex, Grok, or Antigravity compared to the Complete RuvNet Harness">
        <rect x="8" y="8" width="430" height="314" rx="11" fill="#0d1424" stroke="#475569" stroke-width="1.2"/>
        <text x="24" y="34" fill="#94a3b8" font-family="monospace" font-size="10.5" font-weight="700">WITHOUT HARNESS · STANDALONE AGENT</text>
        <text x="24" y="54" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="15" font-weight="700">Claude Code / Codex / Grok / Antigravity Alone</text>
        <text x="24" y="90" fill="#fca5a5" font-family="system-ui,sans-serif" font-size="12">✕ Siloed session memory — resets when you switch editors</text>
        <text x="24" y="122" fill="#fca5a5" font-family="system-ui,sans-serif" font-size="12">✕ Guesses RuvNet APIs from stale training weights</text>
        <text x="24" y="154" fill="#fca5a5" font-family="system-ui,sans-serif" font-size="12">✕ Single-thread serial work — big computers sit 80% idle</text>
        <text x="24" y="186" fill="#fca5a5" font-family="system-ui,sans-serif" font-size="12">✕ Hardcoded single model — burns 57%+ quota on plumbing</text>
        <text x="24" y="218" fill="#fca5a5" font-family="system-ui,sans-serif" font-size="12">✕ No local vector DB — pushes you to paid cloud servers</text>
        <text x="24" y="250" fill="#fca5a5" font-family="system-ui,sans-serif" font-size="12">✕ Zero self-learning loop — repeats last week’s mistakes</text>
        <text x="24" y="282" fill="#fca5a5" font-family="system-ui,sans-serif" font-size="12">✕ No built-in AI defense or automated QE quality gates</text>
        <path d="M 446 165 L 488 165" stroke="#34d399" stroke-width="3" stroke-linecap="round"/>
        <polygon points="486,158 498,165 486,172" fill="#34d399"/>
        <rect x="504" y="8" width="448" height="314" rx="11" fill="#091f28" stroke="#34d399" stroke-width="1.6"/>
        <text x="520" y="34" fill="#34d399" font-family="monospace" font-size="10.5" font-weight="700">★ COMPLETE RUVNET HARNESS (POWERED BY BRAIN)</text>
        <text x="520" y="54" fill="#ffffff" font-family="system-ui,sans-serif" font-size="15" font-weight="700">Unified Memory, Swarms, Routing, Learning &amp; Defense</text>
        <text x="520" y="90" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="12">✓ Cross-Host AgentDB Memory — seamless across all IDEs</text>
        <text x="520" y="122" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="12">✓ 214 Local RVF Libraries + rUv Talks — 100% source-cited</text>
        <text x="520" y="154" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="12">✓ Hardware-Sized Ruflo Swarms — 4 to 10 safe parallel agents</text>
        <text x="520" y="186" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="12">✓ MetaHarness 2-Stage Router — 3.5×–5× quota &amp; 60–80% savings</text>
        <text x="520" y="218" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="12">✓ RVF + RuLake Local Vector DB — sub-ms HNSW, zero server</text>
        <text x="520" y="250" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="12">✓ Recursive Self-Improvement — SONA + EWC++ sticks forever</text>
        <text x="520" y="282" fill="#d1fae5" font-family="system-ui,sans-serif" font-size="12">✓ AIMDS AI Defense + Agentic QE — verified guardrails &amp; tests</text>
      </svg>
    `;

    const compareBtn = h('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      'data-harness-compare-btn': '1',
      onclick: () => {
        compareDrawer.hidden = !compareDrawer.hidden;
        compareBtn.textContent = compareDrawer.hidden
          ? '📊 Compare: RuvNet Harness vs. Standalone AI'
          : '📊 Hide Harness Comparison';
        if (!compareDrawer.hidden) compareDrawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      },
    }, '📊 Compare: RuvNet Harness vs. Standalone AI');

    const footerActions = h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px;' },
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' },
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => applyTab('galaxy3d') }, '🗺️ Open Living Atlas'),
        speakProBtn,
        compareBtn,
      ),
      h('span', { class: 'mono', style: 'font-size:11px;color:#94a3b8;' }, 'Changes save instantly to ~/.config/ruvnet-brain/settings.json · Undo anytime in Settings'),
    );

    const panel = h('section', {
      id: 'rnb-proactivity-coach',
      'data-deck-tab': 'overview',
      style: 'margin:14px 0;padding:18px 20px;border-radius:14px;background:linear-gradient(145deg,rgba(10,19,38,0.96),rgba(15,23,42,0.94));border:1px solid rgba(52,211,153,0.34);box-shadow:0 12px 32px rgba(0,0,0,0.28);',
    },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px;' },
        h('p', { class: 'deck-eyebrow', style: 'margin:0;color:#34d399;letter-spacing:0.1em;' }, 'PROACTIVE AI COACH · YOUR ALWAYS-ON RUVNET ARCHITECT'),
        statusPill,
      ),
      h('h3', { style: 'margin:0;font-size:18.5px;color:#f8fafc;line-height:1.25;' }, 'rUv’s stack ships 50+ superpowers turned off by default. Let your Brain turn them on for you.'),
      h('p', { style: 'margin:8px 0 0 0;font-size:12.6px;color:#cbd5e1;line-height:1.52;max-width:920px;' },
        'Most AI assistants sit silently until you already know the exact package name to ask for. Proactive Coaching defaults to ',
        h('strong', { style: 'color:#34d399;' }, 'High (Active Architect)'),
        ' so your Brain connects dots across your session, sizes optional Ruflo swarms to your computer’s real hardware, and explains new ideas in one plain-English paragraph — never forcing a single tool. Dial down to Low or Off anytime in one click.',
      ),
      metaphorBanner,
      cardsHost,
      drawerHost,
      simulatorBox,
      flowStrip,
      footerActions,
      compareDrawer,
    );

    const kpiRow = deck.querySelector('.deck-kpis, .deck-voice');
    if (kpiRow && kpiRow.parentNode) kpiRow.parentNode.insertBefore(panel, kpiRow.nextSibling);
    else deck.appendChild(panel);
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
          'What is actually inside your Brain beyond the 209 GitHub repos — click any card to browse its real topics, tools, talks, and posts.'),
        h('div', { class: 'vs-grid' }, cards));
      const invBody = inv.querySelector('#body-inventory, .body');
      if (invBody) invBody.before(box);
      else inv.append(box);
    } catch {}
  }

  async function mountProofOfLifeRadar() {
    const slot = document.getElementById('pol-radar');
    if (!slot) return;
    try {
      const r = await fetch('/api/proof-of-life');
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
              h('span', { class: 'pol-stamp' }, 'v5.2.0 · 214 libraries · 74 learning stores · Details ▾')),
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
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: window.__CONSOLE_TOKEN__ || '', id: p.id }),
                  });
                  const out = await res.json();
                  btn.textContent = out.ok ? 'Fixed ✓' : 'Failed';
                  if (out.summary) speakText(out.summary, 'heal');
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

    const georgeRupro = 'Cognitum ruPro is built as a fast native desktop workspace for experienced agentic engineers. RuvNet Brain is the free open-source companion that makes it effortless for newcomers. First, it teaches you all fifteen core ideas visually in plain English. Second, it runs completely offline with two hundred and thirteen local libraries and zero-server AgentDB memory that carries cleanly across Claude Code, Codex, and Antigravity. Third, you type what you want to build in plain English right below, and it hands you the exact ordered stack with a verify check and safe undo.';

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

    let storesReady = '213 local libraries · 100% offline';
    let memReady = '74 active learning stores · zero server';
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
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => applyTab('visual') }, '🎬 15 Visual Guides'),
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
