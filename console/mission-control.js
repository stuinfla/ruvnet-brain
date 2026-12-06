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

    // The long placeholder is clipped mid-word on a phone ("Ask anything in plain Englis"), so at
    // ≤560px it is swapped for the short one authored beside it in the markup.
    const phLong = input.getAttribute('data-ph-long');
    const phShort = input.getAttribute('data-ph-short');
    if (phLong && phShort && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const narrow = window.matchMedia('(max-width: 560px)');
      const applyPlaceholder = () => input.setAttribute('placeholder', narrow.matches ? phShort : phLong);
      applyPlaceholder();
      if (typeof narrow.addEventListener === 'function') narrow.addEventListener('change', applyPlaceholder);
      else if (typeof narrow.addListener === 'function') narrow.addListener(applyPlaceholder);
    }

    let activeDepth = eliToggle?.checked === false ? 'technical' : 'eli15';
    let lastData = null;
    let lockedNodeId = null;
    let inFlight = false;

    // ── Voice Input (Mic) + Natural Voice Speak-Back (ElevenLabs + Browser Fallback) ──
    const micBtn = document.getElementById('mc-mic-btn');
    const autoSpeakBtn = document.getElementById('mc-autospeak-btn');
    const voiceStatus = document.getElementById('mc-voice-status');

    let autoSpeak = false;
    try { autoSpeak = window.localStorage?.getItem('rnb.autoSpeak') === '1'; } catch {}
    let listening = false;
    let recognition = null;
    let speaking = false;
    let loadingSpeech = false;
    let activeAudio = null;
    let activeAudioUrl = null;
    let activeSpeakBtn = null;

    function setVoiceStatus(msg) {
      if (!voiceStatus) return;
      if (!msg) {
        voiceStatus.hidden = true;
        voiceStatus.textContent = '';
      } else {
        voiceStatus.hidden = false;
        voiceStatus.textContent = msg;
      }
    }

    function syncAutoSpeakUi() {
      if (!autoSpeakBtn) return;
      autoSpeakBtn.classList.toggle('is-on', autoSpeak);
      autoSpeakBtn.setAttribute('aria-pressed', autoSpeak ? 'true' : 'false');
      const label = autoSpeakBtn.querySelector('span');
      if (label) label.textContent = autoSpeak ? 'Voice ON' : 'Voice';
    }
    syncAutoSpeakUi();

    if (autoSpeakBtn) {
      autoSpeakBtn.addEventListener('click', () => {
        autoSpeak = !autoSpeak;
        try { window.localStorage?.setItem('rnb.autoSpeak', autoSpeak ? '1' : '0'); } catch {}
        syncAutoSpeakUi();
        if (!autoSpeak && speaking) stopAnswerSpeech();
      });
    }

    const stopVoiceBtn = document.getElementById('mc-stop-voice-btn');
    let floatingStopBtn = document.getElementById('mc-floating-stop-voice');
    if (!floatingStopBtn && typeof document !== 'undefined' && document.body) {
      floatingStopBtn = document.createElement('button');
      floatingStopBtn.type = 'button';
      floatingStopBtn.id = 'mc-floating-stop-voice';
      floatingStopBtn.className = 'mc-floating-stop-voice';
      floatingStopBtn.hidden = true;
      floatingStopBtn.title = 'Immediately pause / stop speaking (Esc)';
      floatingStopBtn.textContent = '⏹ Stop Speaking (Esc)';
      document.body.appendChild(floatingStopBtn);
    }

    function updateSpeakBtnUi(btn = activeSpeakBtn) {
      const active = Boolean(speaking || loadingSpeech);
      if (stopVoiceBtn) stopVoiceBtn.hidden = !active;
      if (floatingStopBtn) floatingStopBtn.hidden = !active;
      if (!btn) return;
      btn.classList.toggle('is-speaking', active);
      btn.setAttribute('aria-pressed', speaking ? 'true' : 'false');
      const span = btn.querySelector('span');
      if (span) span.textContent = loadingSpeech ? 'Voice…' : (speaking ? 'Stop' : 'Listen');
    }

    if (stopVoiceBtn) stopVoiceBtn.addEventListener('click', () => { stopAnswerSpeech(); setVoiceStatus(''); });
    if (floatingStopBtn) floatingStopBtn.addEventListener('click', () => { stopAnswerSpeech(); setVoiceStatus(''); });
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && (speaking || loadingSpeech)) {
          stopAnswerSpeech();
          setVoiceStatus('');
        }
      });
    }

    function stopAnswerSpeech() {
      if (activeAudio) {
        try { activeAudio.pause(); activeAudio.src = ''; } catch {}
        activeAudio = null;
      }
      if (activeAudioUrl) {
        try { URL.revokeObjectURL(activeAudioUrl); } catch {}
        activeAudioUrl = null;
      }
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        try { window.speechSynthesis.cancel(); } catch {}
      }
      speaking = false;
      loadingSpeech = false;
      updateSpeakBtnUi();
    }

    function pickNaturalBrowserVoice() {
      if (typeof window === 'undefined' || !window.speechSynthesis) return null;
      const voices = window.speechSynthesis.getVoices?.() || [];
      if (!voices.length) return null;
      const preferred = [/Ava\s*\(Premium|Enhanced\)/i, /Zoe\s*\(Premium|Enhanced\)/i, /Daniel\s*\(Enhanced\)/i, /Samantha\s*\(Enhanced\)/i, /Natural/i, /Premium/i, /Enhanced/i, /Google US English/i, /Google UK English/i];
      for (const re of preferred) {
        const hit = voices.find((v) => /^en/i.test(v.lang || '') && re.test(v.name || ''));
        if (hit) return hit;
      }
      return voices.find((v) => /^en[-_]US/i.test(v.lang || '')) || voices.find((v) => /^en/i.test(v.lang || '')) || null;
    }

    function speakWithBrowser(text, btn) {
      if (typeof window === 'undefined' || !window.speechSynthesis) {
        stopAnswerSpeech();
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(text);
        const voice = pickNaturalBrowserVoice();
        if (voice) utt.voice = voice;
        utt.rate = 1.0;
        utt.pitch = 1.0;
        speaking = true;
        loadingSpeech = false;
        updateSpeakBtnUi(btn);
        utt.onend = utt.onerror = () => stopAnswerSpeech();
        window.speechSynthesis.speak(utt);
      } catch {
        stopAnswerSpeech();
      }
    }

    function buildSpokenAnswer(data) {
      if (!data) return '';
      const title = String(data.title || '').trim();
      const body = String(summaryForDepth(data) || data.eli15Summary || data.builderSummary || '').trim();
      return [title, body].filter(Boolean).join('. ');
    }

    async function speakAnswer(data, btn = activeSpeakBtn) {
      const text = buildSpokenAnswer(data);
      if (!text) return;
      if (speaking || loadingSpeech) {
        stopAnswerSpeech();
        return;
      }
      activeSpeakBtn = btn || activeSpeakBtn;
      loadingSpeech = true;
      updateSpeakBtnUi(activeSpeakBtn);
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Console-Token': consoleToken(),
          },
          body: JSON.stringify({ token: consoleToken(), text, voice: 'george' }),
        });
        const ct = String(res.headers.get('content-type') || '');
        if (res.ok && ct.includes('audio/')) {
          const blob = await res.blob();
          activeAudioUrl = URL.createObjectURL(blob);
          activeAudio = new Audio(activeAudioUrl);
          loadingSpeech = false;
          speaking = true;
          updateSpeakBtnUi(activeSpeakBtn);
          activeAudio.onended = activeAudio.onerror = () => stopAnswerSpeech();
          await activeAudio.play();
          return;
        }
        speakWithBrowser(text, activeSpeakBtn);
      } catch {
        speakWithBrowser(text, activeSpeakBtn);
      }
    }

    function toggleAskMic() {
      const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
      if (!SR) {
        setVoiceStatus('Voice input requires Chrome, Edge, or Safari with microphone access.');
        setTimeout(() => setVoiceStatus(''), 4500);
        return;
      }
      if (listening && recognition) {
        try { recognition.stop(); } catch {}
        return;
      }
      stopAnswerSpeech();
      recognition = new SR();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      listening = true;
      if (micBtn) {
        micBtn.classList.add('is-listening');
        micBtn.setAttribute('aria-pressed', 'true');
      }
      setVoiceStatus('Listening… speak your question to RuvNet Brain');

      let finalTranscript = '';
      recognition.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const piece = ev.results[i]?.[0]?.transcript || '';
          if (ev.results[i].isFinal) finalTranscript += `${piece} `;
          else interim += piece;
        }
        const live = `${finalTranscript}${interim}`.trim();
        if (live) input.value = live;
        if (finalTranscript.trim()) {
          const q = finalTranscript.trim();
          finalTranscript = '';
          try { recognition.stop(); } catch {}
          setVoiceStatus('');
          runAsk({ question: q, mode: 'instant', fromVoice: true });
        }
      };
      recognition.onerror = (ev) => {
        listening = false;
        if (micBtn) {
          micBtn.classList.remove('is-listening');
          micBtn.setAttribute('aria-pressed', 'false');
        }
        const errCode = ev?.error || '';
        setVoiceStatus(errCode === 'not-allowed'
          ? 'Microphone permission was blocked — allow mic access in your browser address bar.'
          : errCode === 'no-speech'
            ? 'No speech detected — click the mic and try again.'
            : '');
        if (errCode) setTimeout(() => setVoiceStatus(''), 4500);
      };
      recognition.onend = () => {
        listening = false;
        if (micBtn) {
          micBtn.classList.remove('is-listening');
          micBtn.setAttribute('aria-pressed', 'false');
        }
        if (voiceStatus?.textContent?.startsWith('Listening')) setVoiceStatus('');
      };
      try {
        recognition.start();
      } catch {
        listening = false;
        if (micBtn) micBtn.classList.remove('is-listening');
        setVoiceStatus('');
      }
    }

    if (micBtn) {
      micBtn.addEventListener('click', toggleAskMic);
    }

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

    /* How an answer was found. The server tries these in order and reports which one fired in
       `matchConfidence`; the ladder below shows exactly that — it never claims a lane that did not
       run. Counts come from the response itself (`answerBank`) and the live state; when a count is
       not reported, the lane keeps its name and shows no number. */
    const laneOf = (conf) => (conf === 'gold-bank' ? 'gold'
      : conf === 'routed' ? 'routed'
        : conf === 'honest-abstain' ? 'none'
          : 'guide'); // concept-guide · card-hit · whats-new
    const LANE_WORD = {
      'gold-bank': 'Matched a verified explainer',
      'concept-guide': 'Matched a curated concept guide',
      'card-hit': 'Matched a capability card',
      'whats-new': 'Read from the rUv release radar',
      routed: 'Matched to the closest library',
    };
    const TRUST_LEAD = {
      'concept-guide': 'Curated concept guide',
      'card-hit': 'Capability card',
      'whats-new': 'rUv release radar',
    };
    const liveLibraryCount = () => {
      const n = (typeof window !== 'undefined' ? window.RNBDeck?.getState?.() : null)?.sections?.inventory?.count;
      return (typeof n === 'number' && Number.isFinite(n)) ? n : null;
    };
    const num = (n) => Number(n).toLocaleString('en-US');

    const SHAPE_LABELS = {
      what_is_it: 'What it is',
      how_it_works: 'How it works',
      why_important: 'Why it matters',
      good_impl: 'Good implementation',
      good_vs_bad: 'Good vs. bad',
      when_to_use: 'When to use it',
      where_in_app: 'Where it fits',
      how_to_implement: 'Step by step',
    };

    // ── Citations: what each source row can honestly say ────────────────────────────────────────
    // The index stores passages, not line numbers, so a row never claims "L41–58". It shows the
    // file, the passage position when known, the indexed text it starts with, the build date and
    // upstream commit, and a link to that exact file at that exact commit.
    const fmtDay = (iso) => {
      const t = Date.parse(iso || '');
      return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null;
    };
    const safeSourceUrl = (u) => ((typeof u === 'string'
      && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[0-9a-f]{7,40}\/[^\s"'<>]+$/i.test(u)) ? u : null);
    // What a row honestly is. Only a file confirmed in the installed index gets a link; a file the
    // explainer names that the index does not hold says so; a summary is labelled as the Brain's own.
    const provenanceOf = (c) => c.provenance
      || (c.level === 'file' ? ((c.passage || c.excerpt) ? 'indexed-file' : 'curated-reference') : 'brain-summary');
    const PROVENANCE_LABEL = {
      'curated-reference': 'Named by the verified explainer. This file is not in the installed index, so nothing is quoted and no link is claimed.',
      'brain-summary': 'The Brain’s own summary of this library — not a file in rUv’s repo, so there is nothing to open.',
    };
    const citeMeta = (c) => {
      const bits = [];
      if (c.level === 'file') {
        if (c.passage?.n && c.passage?.total) bits.push(`passage ${c.passage.n} of ${c.passage.total}`);
        else if (c.passage?.total) bits.push(`${c.passage.total} ${c.passage.total === 1 ? 'passage' : 'passages'} indexed`);
        else if (provenanceOf(c) === 'curated-reference') bits.push('curated reference');
        if (c.match && c.match.of > 0 && c.passage?.n) bits.push(`best match of ${c.match.passagesScanned} · shares ${c.match.terms} of ${c.match.of} terms`);
      } else if (c.kind === 'card') {
        bits.push('capability card · the Brain’s own summary');
      } else if (c.kind === 'primer') {
        bits.push('architecture primer · the Brain’s own summary');
      }
      const when = fmtDay(c.indexedAt);
      if (when) bits.push(`indexed ${when}`);
      if (c.commit) bits.push(`commit ${c.commit}`);
      return bits.join(' · ');
    };

    // "3 cited · 2 open at the indexed commit · 1 curated reference" — the count never implies more
    // than the rows below can show.
    const sourceCountLine = (cites) => {
      const open = cites.filter((c) => safeSourceUrl(c.url)).length;
      const curated = cites.filter((c) => !safeSourceUrl(c.url) && provenanceOf(c) === 'curated-reference').length;
      const summaries = cites.filter((c) => !safeSourceUrl(c.url) && provenanceOf(c) === 'brain-summary').length;
      const bits = [`${cites.length} cited`];
      if (open && open < cites.length) bits.push(`${open} open at the indexed commit`);
      else if (open) bits.push('each opens at the indexed commit');
      if (curated) bits.push(`${curated} curated ${curated === 1 ? 'reference' : 'references'}`);
      if (summaries) bits.push(`${summaries} Brain ${summaries === 1 ? 'summary' : 'summaries'}`);
      return bits.join(' · ');
    };

    // Text from the answer bank keeps its `code` spans: split on backticks, build <code> nodes.
    const withCode = (text) => String(text || '').split(/(`[^`\n]+`)/g).filter(Boolean).map((part) => (
      (part.length > 2 && part.startsWith('`') && part.endsWith('`'))
        ? h('code', { class: 'mc-inline-code mono' }, part.slice(1, -1))
        : part));

    const isTrustedInlineSvg = (raw) =>
      typeof raw === 'string' && /^\s*<svg\b[\s\S]*<\/svg>\s*$/i.test(raw) && !/<script\b/i.test(raw);

    const clearAnswer = () => {
      lastData = null;
      lockedNodeId = null;
      answerBox.hidden = true;
      answerBox.replaceChildren();
      if (previewBox) previewBox.hidden = false;
      input.value = '';
      input.focus();
    };

    const provenance = (data) => {
      const lane = laneOf(data.matchConfidence);
      const gold = data.answerBank?.totalVerifiedExplainers ?? data.answerBank?.goldEntries;
      const libs = liveLibraryCount();
      const lanes = [
        { key: 'gold', label: 'Verified explainer', sub: (typeof gold === 'number' && gold > 0) ? `Gold Answer Bank · ${num(gold)} entries` : 'Gold Answer Bank' },
        { key: 'guide', label: 'Curated guide', sub: 'concept guides and capability cards' },
        { key: 'routed', label: 'Library match', sub: libs != null ? `closest of ${num(libs)} indexed libraries` : 'closest indexed library' },
      ];
      const abstained = lane === 'none';
      return h('div', { class: `mc-prov${abstained ? ' is-abstain' : ''}`, role: 'group', 'aria-label': 'How this answer was found' },
        h('span', { class: 'mc-prov-k mono' }, abstained ? 'Looked in' : 'Answered from'),
        h('ol', { class: 'mc-prov-lanes' },
          lanes.map((l) => h('li', {
            class: `mc-prov-lane${l.key === lane ? ' is-hit' : ''}${abstained ? ' is-miss' : ''}`,
            'aria-current': l.key === lane ? 'true' : null,
          },
            h('i', { class: 'mc-prov-mark', 'aria-hidden': 'true' }),
            h('span', { class: 'mc-prov-l' }, l.label),
            h('span', { class: 'mc-prov-s' }, abstained ? 'no confident match' : l.sub)))),
        abstained ? h('span', { class: 'mc-prov-verdict' }, 'So it said so, and didn’t guess.') : null);
    };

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
        answerBox.setAttribute('data-kind', 'error');
        const rawErr = String(data?.error || '');
        const isStaleToken = /bad or missing token/i.test(rawErr);
        answerBox.replaceChildren(
          h('div', { class: 'mc-ans-error', role: 'alert' },
            h('strong', {}, isStaleToken ? 'Console session refreshed' : 'Could not run Ask Brain'),
            h('p', {}, isStaleToken
              ? 'This tab belongs to an earlier Console launch. Click Reload Console to reconnect with the live server.'
              : (rawErr || 'Please type a plain-English question or click one of the starters above.')),
            isStaleToken
              ? h('button', { type: 'button', class: 'btn btn-apply', style: 'margin-top:10px', onclick: () => window.location.reload() }, 'Reload Console')
              : null),
        );
        return;
      }

      const clearBtn = h('button', { type: 'button', class: 'mc-reset-btn', onclick: clearAnswer }, 'Clear');

      // ── Not in the corpus: a calm, complete answer in its own right — never dressed up as a result.
      if (data.matchConfidence === 'honest-abstain') {
        answerBox.setAttribute('data-kind', 'abstain');
        replaceClean(
          answerBox,
          h('div', { class: 'mc-ans-head' },
            h('div', { class: 'mc-ans-headline' },
              h('span', { class: 'mc-ans-kicker mono' }, 'Not in the corpus'),
              h('h3', { class: 'mc-ans-title' }, 'The Brain doesn’t have a grounded answer for that.')),
            clearBtn),
          h('p', { class: 'mc-ans-summary' }, data.eli15Summary || 'No confident match was found, so no answer was made up.'),
          provenance(data),
          (Array.isArray(data.suggestions) && data.suggestions.length)
            ? h('div', { class: 'mc-miss-next' },
                h('p', { class: 'mc-ans-next' }, data.builderSummary || 'These are in the corpus — pick one to ask it:'),
                h('div', { class: 'mc-miss-chips', role: 'group', 'aria-label': 'Questions the corpus can answer' },
                  data.suggestions.filter((sg) => sg && sg.question && sg.label).map((sg) => h('button', {
                    type: 'button',
                    class: 'mc-miss-chip',
                    title: `Ask: ${sg.question}`,
                    onclick: () => runAsk({ question: sg.question, mode: 'instant' }),
                  },
                    h('b', {}, sg.label),
                    sg.hint ? h('span', {}, sg.hint) : null))))
            : (data.builderSummary ? h('p', { class: 'mc-ans-next' }, data.builderSummary) : null),
          h('p', { class: 'mc-ans-meta mono' }, `Checked in ${data.latencyMs ?? '—'} ms · on this machine`),
        );
        return;
      }

      answerBox.setAttribute('data-kind', 'answer');
      const readyClis = (data.detectedLocalClis || []).filter((c) => c.readyForTier2);
      const primaryCli = readyClis[0] || null;
      let selectedCliId = data.cliUsed || primaryCli?.id || '';
      const tailorLabel = (cli) => `Tailor to my project with ${cli.name}`;

      // The generic "how an answer is produced" pipeline map lives in the evidence drawer — it is the
      // same picture for every answer, so it does not sit between the reader and this answer.
      const svgContainer = h('div', { class: 'mc-svg-wrap' });
      // diagramSvg is generated locally by our trusted console backend with strict XML escaping.
      svgContainer.innerHTML = data.diagramSvg || '';
      const diagramTip = h('div', { class: 'mc-svg-tooltip-bar', role: 'status', 'aria-live': 'polite' },
        h('span', { class: 'mc-tip-badge mono' }, 'VISUAL MAP'),
        h('span', { class: 'mc-tip-text' }, 'Hover or click any box to see what happens at that step.'));
      const svgCtrl = wireSvgTooltips(svgContainer, diagramTip, () => activeDepth, (id) => { lockedNodeId = id; });
      if (lockedNodeId) svgCtrl?.selectById(lockedNodeId);

      const cites = Array.isArray(data.citations) ? data.citations : [];
      const sources = cites.length
        ? h('div', { class: 'mc-src' },
            h('div', { class: 'mc-src-head' },
              h('span', { class: 'mc-src-k mono' }, data.matchConfidence === 'gold-bank' ? 'Verified sources' : 'Sources'),
              h('span', { class: 'mc-src-n' }, sourceCountLine(cites))),
            h('ul', { class: 'mc-src-list' },
              cites.map((c) => {
                const excerpt = typeof c.excerpt === 'string' ? c.excerpt.trim() : '';
                const role = (c.snippet && c.snippet !== c.title) ? c.snippet : (c.title || '');
                // The role says what the source backs; the excerpt quotes it. When the "role" is just
                // the same indexed text, the quote alone is shown.
                const showRole = Boolean(role) && (!excerpt || !role.startsWith(excerpt.slice(0, 24)));
                const meta = citeMeta(c);
                const url = safeSourceUrl(c.url);
                const prov = provenanceOf(c);
                const provNote = !url ? (PROVENANCE_LABEL[prov] || null) : null;
                return h('li', { class: `mc-src-item is-${prov}` },
                  h('div', { class: 'mc-src-top' },
                    h('span', { class: 'mc-src-repo mono' }, c.repo || c.kind || 'source'),
                    h('code', { class: 'mc-src-path mono' }, c.path || c.title || ''),
                    h('span', { class: 'mc-src-acts' },
                      url ? h('a', {
                        class: 'mc-copy-mini mc-src-open',
                        href: url,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        'aria-label': `Open ${c.path} at the indexed commit on GitHub`,
                      }, 'Open ↗') : null,
                      c.path ? h('button', {
                        type: 'button',
                        class: 'mc-copy-mini',
                        'aria-label': `Copy path ${c.path}`,
                        onclick: (ev) => copyText(c.path, ev.currentTarget, 'Copy'),
                      }, 'Copy') : null)),
                  showRole ? h('span', { class: 'mc-src-role' }, role) : null,
                  excerpt ? h('q', { class: 'mc-src-quote', title: 'Quoted from the installed index. The index stores passages, not line numbers.' }, excerpt) : null,
                  meta ? h('span', { class: 'mc-src-meta mono' }, meta) : null,
                  provNote ? h('span', { class: 'mc-src-prov' }, provNote) : null);
              })))
        : null;

      // "Why this is right": what the answer was checked against, and how fresh that index is.
      // The number is ONLY the files confirmed in the installed index — the same count the technical
      // trace reports ("N of M cited sources are files confirmed in the index"). A curated reference
      // or one of the Brain's own summaries is listed below, but it is never counted as a source
      // file the answer was checked against.
      const confirmed = cites.filter((c) => provenanceOf(c) === 'indexed-file');
      const unconfirmed = cites.length - confirmed.length;
      const indexedTimes = (confirmed.length ? confirmed : cites).map((c) => Date.parse(c.indexedAt || '')).filter(Number.isFinite);
      const lastIndexed = indexedTimes.length ? fmtDay(new Date(Math.max(...indexedTimes)).toISOString()) : null;
      const verb = data.matchConfidence === 'gold-bank' ? 'Checked against' : 'Drawn from';
      const whyText = confirmed.length
        ? `${verb} ${confirmed.length} ${confirmed.length === 1 ? 'source file' : 'source files'} confirmed in the installed index${lastIndexed ? `, last indexed ${lastIndexed}` : ''}.`
          + (unconfirmed ? ` ${unconfirmed} more ${unconfirmed === 1 ? 'is' : 'are'} listed below but not counted: ${unconfirmed === 1 ? 'it is not a file' : 'they are not files'} confirmed in the index.` : ' Each one is listed below with where it comes from.')
        : `None of the ${cites.length} cited ${cites.length === 1 ? 'source is a file' : 'sources are files'} confirmed in the installed index. Each one is listed below with what it is.`;
      const whyLine = cites.length
        ? h('p', { class: 'mc-why' },
            h('b', {}, 'Why this is right'),
            h('span', {}, whyText))
        : null;

      // The first screen carries ONE calm line of trust under the picture: which lane answered, what
      // it was checked against, how long it took, what it cost. Every number is the same one the full
      // "Answered from" lanes and "Why this is right" sentence report inside "Show the working".
      const trustLane = laneOf(data.matchConfidence);
      const trustGold = data.answerBank?.totalVerifiedExplainers ?? data.answerBank?.goldEntries;
      const trustLibs = liveLibraryCount();
      const trustLead = trustLane === 'gold' ? 'Verified explainer'
        : trustLane === 'routed' ? 'Library match'
          : (TRUST_LEAD[data.matchConfidence] || 'Curated guide');
      const trustChecked = confirmed.length
        ? `${verb} ${confirmed.length} confirmed ${confirmed.length === 1 ? 'source file' : 'source files'}${unconfirmed ? ` (+${unconfirmed} listed, not counted)` : ''}`
        : (cites.length ? `${cites.length} ${cites.length === 1 ? 'source' : 'sources'} listed, none confirmed in the installed index` : null);
      const trustBits = [
        trustLane === 'gold'
          ? ((typeof trustGold === 'number' && trustGold > 0) ? `Gold Answer Bank (${num(trustGold)} entries)` : 'Gold Answer Bank')
          : trustLane === 'routed'
            ? (trustLibs != null ? `closest of ${num(trustLibs)} indexed libraries` : 'closest indexed library')
            : null,
        trustChecked,
        typeof data.latencyMs === 'number' ? `${data.latencyMs} ms` : null,
        data.costUsd === 0 ? '$0 API spend' : null,
      ].filter(Boolean);
      const trustStrip = h('p', {
        class: `mc-trust-strip${confirmed.length ? ' is-confirmed' : ''}`,
        role: 'note',
        'aria-label': 'How this answer was verified',
      },
        h('i', { class: 'mc-trust-mark', 'aria-hidden': 'true' }),
        h('b', { class: 'mc-trust-lead' }, trustLead),
        trustBits.length ? h('span', { class: 'mc-trust-rest' }, `· ${trustBits.join(' · ')}`) : null);

      const showBuilder = activeDepth !== 'eli15';
      const whereBox = (showBuilder && data.whereInApp)
        ? h('div', { class: 'mc-where' },
            h('span', { class: 'mc-where-k mono' }, 'Where it fits'),
            h('p', {}, data.whereInApp))
        : null;

      const codeBlock = (showBuilder && data.starterCode)
        ? h('div', { class: 'mc-code' },
            h('div', { class: 'mc-code-head' },
              h('span', { class: 'mc-code-k mono' }, 'Starter code'),
              h('button', {
                type: 'button',
                class: 'mc-copy-mini',
                onclick: (ev) => copyText(data.starterCode, ev.currentTarget, 'Copy'),
              }, 'Copy')),
            h('pre', { class: 'mc-code-pre mono' }, data.starterCode))
        : null;

      const cmdBlock = (!codeBlock && data.starterCommand) ? h('div', { class: 'mc-cmd-strip' },
        h('div', { class: 'mc-cmd-code-wrap' },
          h('span', { class: 'mc-cmd-kicker mono' }, 'Try it'),
          h('code', { class: 'mc-cmd-code mono' }, data.starterCommand)),
        h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onclick: (ev) => copyText(data.starterCommand, ev.currentTarget, 'Copy'),
        }, 'Copy')) : null;

      const followUpList = Array.isArray(data.followUps)
        ? data.followUps.filter((q) => typeof q === 'string' && q.trim()).slice(0, 3)
        : [];
      const followUpsBox = followUpList.length
        ? h('div', { class: 'mc-followup-wrap', role: 'region', 'aria-label': 'Delve further' },
            h('span', { class: 'mc-followup-head mono' }, 'Delve further'),
            h('div', { class: 'mc-followup-chips' },
              followUpList.map((fu) => h('button', {
                type: 'button',
                class: 'mc-followup-chip',
                'data-followup-q': fu,
                onclick: async () => {
                  input.value = fu;
                  await runAsk({ question: fu, mode: 'instant' });
                  answerBox.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                },
              }, fu))))
        : null;

      // Which editor tailors the answer: the same segmented pill as Simple / Builder / Deep.
      const pickCli = (id) => {
        selectedCliId = id;
        tier2Select?.querySelectorAll('[data-cli]').forEach((b) => {
          const on = b.getAttribute('data-cli') === id;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
          b.setAttribute('tabindex', on ? '0' : '-1');
        });
        const chosen = readyClis.find((c) => c.id === id);
        if (chosen && tier2Btn) {
          tier2Btn.textContent = tailorLabel(chosen);
          tier2Btn.title = `Optional: sends this grounded evidence to your already signed-in ${chosen.name} CLI. No extra API spend.`;
        }
      };
      const tier2Select = readyClis.length > 1
        ? h('div', {
            class: 'mc-depth-pills mc-cli-pills',
            role: 'radiogroup',
            'aria-label': 'Choose which local CLI tailors the answer',
          },
          readyClis.map((c, i) => h('button', {
            type: 'button',
            class: `mc-seg-pill${c.id === selectedCliId ? ' is-active' : ''}`,
            role: 'radio',
            'aria-checked': c.id === selectedCliId ? 'true' : 'false',
            tabindex: c.id === selectedCliId ? '0' : '-1',
            'data-cli': c.id,
            onclick: () => pickCli(c.id),
            onkeydown: (ev) => {
              const step = (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') ? 1 : (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') ? -1 : 0;
              if (!step) return;
              ev.preventDefault();
              const next = readyClis[(i + step + readyClis.length) % readyClis.length];
              pickCli(next.id);
              tier2Select?.querySelector(`[data-cli="${next.id}"]`)?.focus();
            },
          }, c.name)))
        : null;
      const selectedCli = readyClis.find((c) => c.id === selectedCliId) || primaryCli;

      const tier2Btn = h('button', {
        type: 'button',
        class: 'btn btn-apply btn-sm mc-tier2-btn',
        id: 'mc-tier2-btn',
        disabled: !primaryCli || inFlight,
        title: selectedCli
          ? `Optional: sends this grounded evidence to your already signed-in ${selectedCli.name} CLI. No extra API spend.`
          : 'No signed-in local CLI found on PATH — use Copy grounded prompt instead',
        onclick: () => {
          if (!primaryCli) return;
          runAsk({ question: data.question, mode: 'local-cli', cli: selectedCliId || primaryCli.id });
        },
      }, selectedCli ? tailorLabel(selectedCli) : 'No signed-in local CLI found');

      const copyPromptBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        id: 'mc-copy-prompt-btn',
        onclick: (ev) => copyText(data.copyPrompt, ev.currentTarget, 'Copy grounded prompt'),
      }, 'Copy grounded prompt');

      const tier2Panel = (data.tier2Attempted && data.tier2Ok && data.tailoredAnswer)
        ? h('div', { class: 'mc-tier2-panel', id: 'mc-tier2-output' },
            h('div', { class: 'mc-tier2-head' },
              h('span', { class: 'chip tone-green' }, `Tailored by ${data.cliName || data.cliUsed} · local CLI`)),
            h('pre', { class: 'mc-tier2-pre' }, data.tailoredAnswer))
        : (data.tier2Attempted && !data.tier2Ok && data.fallbackReason)
          ? h('div', { class: 'mc-tier2-panel is-fallback', id: 'mc-tier2-output', role: 'status' },
              h('strong', {}, 'The local CLI could not tailor this: '),
              data.fallbackReason)
          : null;

      const cliMatrix = h('div', { class: 'mc-cli-matrix' },
        (data.detectedLocalClis || []).map((c) => h('span', {
          class: `mc-cli-pill mono ${c.readyForTier2 ? 'is-ready' : 'is-absent'}`,
          title: c.statusNote,
        }, `${c.name}: ${c.readyForTier2 ? 'ready' : c.statusNote}`)));

      // The technical trace is the record of THIS request: each lane the question went through, in
      // order, and what it returned (with the overlap scores the server actually computed).
      const traceSteps = Array.isArray(data.trace) ? data.trace.filter((t) => t && t.step) : [];
      const TRACE_WORD = { hit: 'match', miss: 'no match', info: 'step' };
      const traceBlock = traceSteps.length
        ? h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'Technical trace · what was checked, in order'),
            h('ol', { class: 'mc-trace' }, traceSteps.map((t, i) => h('li', { class: `mc-trace-step is-${t.outcome || 'info'}` },
              h('span', { class: 'mc-trace-n mono', 'aria-hidden': 'true' }, String(i + 1).padStart(2, '0')),
              h('span', { class: 'mc-trace-body' },
                h('span', { class: 'mc-trace-top' },
                  h('b', {}, t.step),
                  h('span', { class: 'mc-trace-out mono' }, TRACE_WORD[t.outcome] || 'step')),
                t.detail ? h('span', { class: 'mc-trace-d' }, t.detail) : null)))))
        : h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'Technical trace'),
            h('p', { class: 'mc-ev-tech' }, data.technicalSummary || 'No extra technical trace.'));

      const metaBits = [
        LANE_WORD[data.matchConfidence] || 'Matched in the corpus',
        `${cites.length} ${cites.length === 1 ? 'source' : 'sources'} cited`,
        typeof data.latencyMs === 'number' ? `${data.latencyMs} ms` : null,
        'answered on this machine',
        data.costUsd === 0 ? 'no API spend' : null,
      ].filter(Boolean);

      const evidenceDrawer = h('details', {
        class: 'mc-evidence-drawer',
        id: 'mc-evidence-drawer',
        // Simple keeps the working folded away; Builder and Deep show it without a click.
        open: activeDepth !== 'eli15' ? true : null,
      },
        h('summary', { class: 'mc-evidence-sum' },
          h('span', {}, 'Show the working'),
          h('span', { class: 'mc-pill-muted mono' }, traceSteps.length ? `${traceSteps.length}-step trace · pipeline · portable prompt` : 'pipeline · technical trace · portable prompt')),
        h('div', { class: 'mc-evidence-body' },
          h('div', { class: 'mc-ev-section mc-ev-trust' },
            h('h4', { class: 'mc-ev-label mono' }, 'Where this answer came from'),
            provenance(data),
            whyLine,
            h('p', { class: 'mc-ans-meta mono' }, metaBits.join(' · '))),
          h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'How an answer is produced'),
            svgContainer,
            diagramTip),
          traceBlock,
          h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'Local CLIs found (no credentials are read)'),
            cliMatrix),
          h('div', { class: 'mc-ev-section' },
            h('h4', { class: 'mc-ev-label mono' }, 'Portable grounded prompt'),
            h('pre', { class: 'mc-prompt-pre mono' }, data.copyPrompt || ''))));

      const shapeLabel = data.questionShape ? (SHAPE_LABELS[data.questionShape] || null) : null;

      // ── Deep: its own technical reference, not Builder with a longer first paragraph. ──────────
      const dp = (activeDepth === 'technical' && data.deep && typeof data.deep === 'object') ? data.deep : null;
      const ids = dp?.identifiers || {};
      const idGroup = (label, list, cls = '') => ((Array.isArray(list) && list.length)
        ? h('div', { class: 'mc-deep-ids-row' },
            h('span', { class: 'mc-deep-k mono' }, label),
            h('span', { class: 'mc-deep-idlist' }, list.map((v) => h('code', { class: `mc-deep-id mono ${cls}` }, v))))
        : null);
      const deepSection = (label, ...body) => {
        const kids = body.flat().filter(Boolean);
        return kids.length ? h('section', { class: 'mc-deep-sec' }, h('h4', { class: 'mc-deep-h mono' }, label), kids) : null;
      };
      const deepBox = dp ? h('div', { class: 'mc-deep', 'aria-label': 'Technical reference' },
        h('div', { class: 'mc-deep-head' },
          h('span', { class: 'mc-deep-kicker mono' }, 'Technical reference'),
          dp.basis ? h('span', { class: 'mc-deep-basis' }, dp.basis) : null),
        (Array.isArray(dp.surfaces) && dp.surfaces.length)
          ? h('dl', { class: 'mc-deep-surfaces' }, dp.surfaces.map((sf) => h('div', {},
              h('dt', { class: 'mono' }, sf.label), h('dd', { class: 'mono' }, sf.value))))
          : null,
        deepSection('Under the hood', dp.underTheHood ? h('p', {}, withCode(dp.underTheHood)) : null),
        deepSection('Integration notes',
          (Array.isArray(dp.integration) && dp.integration.length)
            ? h('ul', { class: 'mc-deep-list' }, dp.integration.map((t) => h('li', {}, withCode(t))))
            : null),
        deepSection('CLI & API usage',
          (Array.isArray(dp.usageCommands) && dp.usageCommands.length)
            ? h('div', { class: 'mc-deep-cmds' }, dp.usageCommands.map((cmd) => h('div', { class: 'mc-deep-cmd' },
                h('code', { class: 'mono' }, cmd),
                h('button', { type: 'button', class: 'mc-copy-mini', 'aria-label': `Copy command ${cmd}`, onclick: (ev) => copyText(cmd, ev.currentTarget, 'Copy') }, 'Copy'))))
            : null,
          idGroup('Commands', ids.commands),
          idGroup('API & hook names', ids.apis)),
        deepSection('Files, config & packages',
          idGroup('Files & config', ids.files),
          idGroup('Packages & repos', ids.packages)),
        dp.walkthrough
          ? deepSection('Step by step', h('pre', { class: 'mc-code-pre mono' }, dp.walkthrough))
          : null) : null;

      // Simple shows the same picture with plain-English subtitles; Builder and Deep keep the
      // technical ones. Both are produced by the console backend from the answer bank.
      let conceptDiagramBox = null;
      const conceptSvg = (activeDepth === 'eli15' && isTrustedInlineSvg(data.svgDiagramSimple))
        ? data.svgDiagramSimple
        : data.svgDiagram;
      if (isTrustedInlineSvg(conceptSvg)) {
        const inner = h('div', { class: 'ask-diagram-inner' });
        inner.innerHTML = conceptSvg;
        conceptDiagramBox = h('figure', { class: 'ask-diagram-box' }, inner);
      }

      const goodList = Array.isArray(data.goodVsBad?.good) ? data.goodVsBad.good : [];
      const badList = Array.isArray(data.goodVsBad?.bad) ? data.goodVsBad.bad : [];
      const goodVsBadBox = (showBuilder && (goodList.length || badList.length))
        ? h('div', { class: 'mc-gold-grid mc-gold-goodbad' },
            goodList.length ? h('div', { class: 'mc-gold-card is-good' },
              h('div', { class: 'mc-gold-head mono' }, 'Do this'),
              h('ul', { class: 'mc-gold-list' }, goodList.map((item) => h('li', {}, withCode(item))))) : null,
            badList.length ? h('div', { class: 'mc-gold-card is-bad' },
              h('div', { class: 'mc-gold-head mono' }, 'Avoid this'),
              h('ul', { class: 'mc-gold-list' }, badList.map((item) => h('li', {}, withCode(item))))) : null)
        : null;

      const useList = Array.isArray(data.whenToUse) ? data.whenToUse : [];
      const skipList = Array.isArray(data.whenToSkip) ? data.whenToSkip : [];
      const whenBox = (useList.length || skipList.length)
        ? h('div', { class: 'mc-gold-grid mc-gold-when' },
            useList.length ? h('div', { class: 'mc-gold-card is-use' },
              h('div', { class: 'mc-gold-head mono' }, 'Reach for it when'),
              h('ul', { class: 'mc-gold-list' }, useList.map((item) => h('li', {}, withCode(item))))) : null,
            skipList.length ? h('div', { class: 'mc-gold-card is-skip' },
              h('div', { class: 'mc-gold-head mono' }, 'Skip it when'),
              h('ul', { class: 'mc-gold-list' }, skipList.map((item) => h('li', {}, withCode(item))))) : null)
        : null;

      const speakBtn = h('button', {
        type: 'button',
        class: 'mc-ans-speak-btn',
        id: 'mc-ans-speak-btn',
        'aria-pressed': 'false',
        title: 'Hear this answer spoken aloud in a natural voice',
        onclick: () => speakAnswer(data, speakBtn),
      },
        (() => {
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('viewBox', '0 0 24 24');
          svg.setAttribute('aria-hidden', 'true');
          svg.innerHTML = '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>';
          return svg;
        })(),
        h('span', {}, 'Listen'));
      activeSpeakBtn = speakBtn;
      clearBtn.addEventListener('click', () => stopAnswerSpeech());

      replaceClean(
        answerBox,
        h('div', { class: 'mc-ans-head' },
          h('div', { class: 'mc-ans-headline' },
            h('span', { class: 'mc-ans-kicker mono' }, shapeLabel || 'Answer'),
            h('div', { class: 'mc-ans-titlerow' },
              h('h3', { class: 'mc-ans-title' }, data.title || 'Answer'),
              // The package it ships as is a small chip beside the name — never "Ruflo — ruflo".
              (typeof data.packageChip === 'string' && data.packageChip)
                ? h('span', { class: 'mc-ans-pkg mono', title: 'How it is installed or where it lives' }, data.packageChip)
                : null)),
          h('div', { class: 'mc-ans-head-actions' }, speakBtn, clearBtn)),
        h('p', { class: 'mc-ans-summary' }, dp?.lede ? withCode(dp.lede) : summaryForDepth(data)),
        // Visual first: the picture sits directly under the plain-English answer, on screen one.
        conceptDiagramBox,
        trustStrip,
        deepBox,
        sources,
        dp ? null : whereBox,
        whenBox,
        goodVsBadBox,
        codeBlock,
        cmdBlock,
        followUpsBox,
        h('div', { class: 'mc-action-bar' },
          tier2Select,
          // One row: the two actions never split (the copy button used to drop to a line of its own).
          h('div', { class: 'mc-action-pair' },
            tier2Btn,
            copyPromptBtn)),
        tier2Panel,
        evidenceDrawer,
      );

      // A new answer brings its picture onto screen one. The card sits under a tall hero, so unless
      // the picture is already fully in view the card's top is scrolled to just below the sticky
      // header (its scroll-margin-top). Depth-pill re-renders and local-CLI tailoring never move the page.
      if (fresh && !data.tier2Attempted) {
        const anchor = conceptDiagramBox || answerBox;
        const box = anchor.getBoundingClientRect?.();
        const viewH = window.innerHeight || document.documentElement.clientHeight || 0;
        if (box && viewH && (box.top < 0 || box.bottom > viewH)) answerBox.scrollIntoView?.({ block: 'start' });
      }
    }

    async function runAsk({ question, mode = 'instant', cli = null, fromVoice = false } = {}) {
      const q = String(question ?? input.value ?? '').trim();
      if (!q || inFlight) return;
      closeCompass();
      stopAnswerSpeech();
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
        if ((fromVoice || autoSpeak) && Boolean(data?.ok)) {
          speakAnswer(data, activeSpeakBtn);
        }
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

    // ── Question Compass (type-ahead) + 5 Confidence Journeys + Browse All 500 Guides Drawer ──
    const searchWrap = document.getElementById('mc-ask-search-wrap');
    const compassBox = document.getElementById('mc-compass');
    const journeyBtns = Array.from(document.querySelectorAll('[data-ask-journey]'));
    const browseBtn = document.getElementById('mc-browse-all-btn');
    const browseCount = document.getElementById('mc-browse-count');
    const catalogDrawer = document.getElementById('mc-catalog-drawer');
    const catalogClose = document.getElementById('mc-catalog-close');
    const catalogSearch = document.getElementById('mc-catalog-search');
    const catalogEngines = document.getElementById('mc-catalog-engines');
    const catalogMeta = document.getElementById('mc-catalog-meta');
    const catalogList = document.getElementById('mc-catalog-list');

    const ENGINE_BADGE_LABEL = {
      ruvector: 'RuVector',
      ruflo: 'Ruflo',
      agentdb: 'AgentDB',
      metaharness: 'MetaHarness',
      cognitum: 'Cognitum',
      'ruvnet-brain': 'RuvNet Brain',
      ruvnet: 'RuvNet Stack',
      specialized: 'Specialized',
    };

    let catalogPayload = null;
    let catalogPromise = null;
    let compassItems = [];
    let compassActiveIdx = -1;
    let activeCatalogEngine = 'all';
    let catalogLimit = 80;

    function loadAskCatalog() {
      if (catalogPayload) return Promise.resolve(catalogPayload);
      if (catalogPromise) return catalogPromise;
      catalogPromise = fetch('/api/ask-catalog')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.ok && Array.isArray(data.items)) {
            catalogPayload = data;
            if (browseCount) browseCount.textContent = String(data.totalCount || data.items.length);
            return data;
          }
          return null;
        })
        .catch(() => null);
      return catalogPromise;
    }

    function scoreCompassItem(item, queryLower, tokens) {
      const q = String(item.question || '').toLowerCase();
      const t = String(item.title || '').toLowerCase();
      const r = String(item.matchedRepo || '').toLowerCase();
      const c = String(item.category || '').toLowerCase();
      const s = String(item.eli15Summary || '').toLowerCase();
      const all = `${q} ${t} ${r} ${c} ${s}`;

      let score = item.kind === 'concept' ? 4 : 0;
      if (q.includes(queryLower)) score += 32;
      if (t.includes(queryLower)) score += 24;
      if (r === queryLower || r.includes(queryLower)) score += 20;
      if (c.includes(queryLower)) score += 10;
      if (s.includes(queryLower)) score += 6;

      let matched = 0;
      for (const tok of tokens) {
        if (!all.includes(tok)) continue;
        matched++;
        if (q.includes(tok)) score += 9;
        if (t.includes(tok)) score += 7;
        if (r.includes(tok)) score += 7;
        if (c.includes(tok)) score += 3;
        if (s.includes(tok)) score += 2;
      }
      if (tokens.length > 0 && matched === 0) return -1;
      if (tokens.length >= 2 && matched === tokens.length) score += 16;
      else if (tokens.length >= 3 && matched < Math.ceil(tokens.length * 0.5)) return -1;
      return score;
    }

    function closeCompass() {
      if (!compassBox) return;
      compassBox.hidden = true;
      compassBox.replaceChildren();
      compassItems = [];
      compassActiveIdx = -1;
      input.setAttribute('aria-expanded', 'false');
    }

    function syncCompassHighlight() {
      if (!compassBox) return;
      const rows = Array.from(compassBox.querySelectorAll('.mc-compass-item'));
      rows.forEach((row, i) => {
        const active = i === compassActiveIdx;
        row.classList.toggle('is-highlighted', active);
        row.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }

    function renderCompass(items, queryClean) {
      if (!compassBox) return;
      if (!items.length) {
        closeCompass();
        return;
      }
      compassItems = items.slice(0, 5);
      compassActiveIdx = -1;
      const headText = queryClean.length >= 2
        ? `Question Compass · Top ${compassItems.length} verified ${compassItems.length === 1 ? 'guide' : 'guides'}`
        : 'Question Compass · Popular verified guides';
      replaceClean(
        compassBox,
        h('div', { class: 'mc-compass-head mono' }, headText),
        compassItems.map((it, idx) => h('button', {
          type: 'button',
          role: 'option',
          class: 'mc-compass-item',
          'aria-selected': 'false',
          'data-compass-q': it.question,
          onmousedown: (ev) => {
            ev.preventDefault();
          },
          onclick: () => {
            closeCompass();
            runAsk({ question: it.question, mode: 'instant' });
          },
          onmouseenter: () => {
            compassActiveIdx = idx;
            syncCompassHighlight();
          },
        },
          h('div', { class: 'mc-compass-top' },
            h('span', { class: 'mc-engine-badge mono', 'data-engine': it.engine || 'specialized' },
              it.matchedRepo || ENGINE_BADGE_LABEL[it.engine] || 'Guide'),
            h('span', { class: 'mc-compass-cat' }, it.category || ''),
            h('span', { class: 'mc-compass-go mono' }, 'Ask ↵')),
          h('div', { class: 'mc-compass-q' }, it.question),
          it.eli15Summary ? h('div', { class: 'mc-compass-sub' }, it.eli15Summary) : null)),
      );
      compassBox.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }

    let compassSeq = 0;
    async function updateCompass({ onFocus = false } = {}) {
      if (!compassBox) return;
      const raw = String(input.value || '').trim();
      if (!onFocus && raw.length < 2 && document.activeElement !== input) {
        closeCompass();
        return;
      }
      const seq = ++compassSeq;
      const queryLower = raw.toLowerCase();
      if (catalogPayload?.items?.length) {
        if (queryLower.length < 2) {
          const featured = catalogPayload.items.filter((it) => it.featured).slice(0, 5);
          renderCompass(featured.length ? featured : catalogPayload.items.slice(0, 5), '');
          return;
        }
        const tokens = queryLower.split(/[^a-z0-9.+-]+/).map((w) => w.trim()).filter((w) => w.length >= 2);
        const scored = [];
        for (let i = 0; i < catalogPayload.items.length; i++) {
          const it = catalogPayload.items[i];
          const sc = scoreCompassItem(it, queryLower, tokens);
          if (sc > 0) scored.push({ it, sc, i });
        }
        scored.sort((a, b) => (b.sc - a.sc) || (a.i - b.i));
        renderCompass(scored.slice(0, 5).map((x) => x.it), queryLower);
        return;
      }

      // Fast server fallback while the full catalog warms up
      try {
        const res = await fetch(`/api/ask-suggest?q=${encodeURIComponent(raw)}&limit=5`);
        const data = res.ok ? await res.json() : null;
        if (seq !== compassSeq) return;
        if (data?.ok && Array.isArray(data.items) && (document.activeElement === input || raw.length >= 2)) {
          renderCompass(data.items.slice(0, 5), queryLower);
        }
      } catch {}
      loadAskCatalog();
    }

    if (compassBox) {
      input.addEventListener('focus', () => {
        loadAskCatalog();
        updateCompass({ onFocus: true });
      });
      input.addEventListener('input', () => {
        updateCompass({ onFocus: document.activeElement === input });
      });
      input.addEventListener('keydown', (ev) => {
        if (compassBox.hidden || !compassItems.length) return;
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          compassActiveIdx = (compassActiveIdx + 1) % compassItems.length;
          syncCompassHighlight();
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          compassActiveIdx = (compassActiveIdx - 1 + compassItems.length) % compassItems.length;
          syncCompassHighlight();
        } else if (ev.key === 'Enter' && compassActiveIdx >= 0 && compassItems[compassActiveIdx]) {
          ev.preventDefault();
          const chosen = compassItems[compassActiveIdx];
          closeCompass();
          runAsk({ question: chosen.question, mode: 'instant' });
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closeCompass();
        }
      });
      document.addEventListener('click', (ev) => {
        if (searchWrap && !searchWrap.contains(ev.target)) closeCompass();
      });
    }

    for (const jBtn of journeyBtns) {
      jBtn.addEventListener('click', () => {
        const q = jBtn.getAttribute('data-ask-journey') || '';
        if (q) runAsk({ question: q, mode: 'instant' });
      });
    }

    function filterCatalogItems() {
      if (!catalogPayload?.items) return [];
      const q = String(catalogSearch?.value || '').trim().toLowerCase();
      const tokens = q.split(/[^a-z0-9.+-]+/).map((w) => w.trim()).filter((w) => w.length >= 2);
      const pool = activeCatalogEngine === 'all'
        ? catalogPayload.items
        : catalogPayload.items.filter((it) => it.engine === activeCatalogEngine || it.matchedRepo.toLowerCase() === activeCatalogEngine);
      if (q.length < 2) return pool;
      const scored = [];
      for (let i = 0; i < pool.length; i++) {
        const it = pool[i];
        const sc = scoreCompassItem(it, q, tokens);
        if (sc > 0) scored.push({ it, sc, i });
      }
      scored.sort((a, b) => (b.sc - a.sc) || (a.i - b.i));
      return scored.map((x) => x.it);
    }

    function renderCatalogDrawer() {
      if (!catalogDrawer || !catalogList || !catalogEngines || !catalogMeta) return;
      if (!catalogPayload?.items) {
        catalogMeta.textContent = 'Loading verified guides…';
        replaceClean(catalogList, h('div', { class: 'mc-catalog-empty' }, 'Loading verified guide catalog…'));
        return;
      }

      const engines = [
        { id: 'all', label: 'All', count: catalogPayload.totalCount || catalogPayload.items.length },
        ...(Array.isArray(catalogPayload.engines) ? catalogPayload.engines : []),
      ];

      replaceClean(
        catalogEngines,
        engines.map((eng) => h('button', {
          type: 'button',
          role: 'tab',
          class: `mc-choice-pill mc-catalog-pill${activeCatalogEngine === eng.id ? ' is-active' : ''}`,
          'aria-selected': activeCatalogEngine === eng.id ? 'true' : 'false',
          'data-catalog-engine': eng.id,
          onclick: () => {
            activeCatalogEngine = eng.id;
            catalogLimit = 80;
            renderCatalogDrawer();
          },
        }, `${eng.label} (${eng.count})`)),
      );

      const matched = filterCatalogItems();
      const shown = matched.slice(0, catalogLimit);
      const total = catalogPayload.totalCount || catalogPayload.items.length;
      catalogMeta.textContent = matched.length === total
        ? `${total} verified guides (${catalogPayload.conceptCount || 14} concepts + ${catalogPayload.questionCount || 500} Q&As)`
        : `Showing ${matched.length} of ${total} verified guides`;

      if (!shown.length) {
        replaceClean(
          catalogList,
          h('div', { class: 'mc-catalog-empty' }, 'No verified guides match that filter — try clearing the search or picking All.'),
        );
        return;
      }

      const moreBtn = matched.length > shown.length
        ? h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-sm mc-catalog-more',
            onclick: () => {
              catalogLimit += 150;
              renderCatalogDrawer();
            },
          }, `Show ${Math.min(150, matched.length - shown.length)} more (${matched.length - shown.length} remaining)`)
        : null;

      replaceClean(
        catalogList,
        shown.map((it) => h('button', {
          type: 'button',
          class: 'mc-catalog-item',
          'data-catalog-id': it.id,
          onclick: () => {
            setCatalogOpen(false);
            runAsk({ question: it.question, mode: 'instant' });
          },
        },
          h('div', { class: 'mc-catalog-item-top' },
            h('span', { class: 'mc-engine-badge mono', 'data-engine': it.engine || 'specialized' },
              it.matchedRepo || ENGINE_BADGE_LABEL[it.engine] || 'Guide'),
            h('span', { class: 'mc-catalog-item-cat' }, it.category || ''),
            h('span', { class: 'mc-catalog-item-id mono' }, it.kind === 'concept' ? 'Concept' : it.id)),
          h('div', { class: 'mc-catalog-item-q' }, it.question),
          it.eli15Summary ? h('div', { class: 'mc-catalog-item-sub' }, it.eli15Summary) : null)),
        moreBtn,
      );
    }

    function setCatalogOpen(open) {
      if (!catalogDrawer || !browseBtn) return;
      catalogDrawer.hidden = !open;
      browseBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      browseBtn.classList.toggle('is-open', open);
      if (open) {
        closeCompass();
        renderCatalogDrawer();
        loadAskCatalog().then(() => renderCatalogDrawer());
        setTimeout(() => catalogSearch?.focus(), 20);
      }
    }

    if (browseBtn && catalogDrawer) {
      browseBtn.addEventListener('click', () => setCatalogOpen(catalogDrawer.hidden));
      catalogClose?.addEventListener('click', () => setCatalogOpen(false));
      catalogSearch?.addEventListener('input', () => {
        catalogLimit = 80;
        renderCatalogDrawer();
      });
      // Pre-warm catalog quietly after initial paint so Question Compass & Browse badge show live count immediately.
      setTimeout(() => { loadAskCatalog(); }, 120);
    }

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      closeCompass();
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
      const target = document.getElementById('mc-ask-form') || card;
      if (target?.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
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
    // Any element on the page can hand a question to the Brain (e.g. the "which tool, when" rows).
    for (const el of document.querySelectorAll('[data-ov-ask]')) {
      el.addEventListener('click', () => askBrainFn(el.getAttribute('data-ov-ask') || ''));
    }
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
