// rnbc-inventory.mjs — enumerate EVERY interactive element on a console page and give each one a
// semantic key, so a click-everything test can prove it handled every element (RNBC QA 2026-10-01).
//
// "Interactive" is deliberately wide: anything focusable or clickable by a person — links, buttons,
// inputs, summaries, ARIA buttons/switches, positive tabindex — PLUS any element whose computed cursor
// is `pointer` and that is not inside one of those (a clickable <div> is still a control). An element
// the classifier cannot name gets the key `UNCLASSIFIED:…`, which the test treats as a failure: an
// element with no rule is an element nobody has said what it does.
import fs from 'node:fs';
import path from 'node:path';

/** Runs IN THE PAGE. Returns [{ key, tag, text, visible, disabled, href }]. */
export function inventoryInPage(pageName) {
  const SEL = 'a[href], button, input, select, textarea, summary, [role="button"], [role="switch"], [role="tab"], [tabindex]:not([tabindex="-1"])';
  const base = [...document.querySelectorAll(SEL)];
  const inBase = (el) => base.some((b) => b !== el && b.contains(el));
  const pointer = [...document.querySelectorAll('body *')].filter((el) => {
    if (base.includes(el) || inBase(el) || base.some((b) => el.contains(b))) return false;
    const cs = getComputedStyle(el);
    if (cs.cursor !== 'pointer') return false;
    const parent = el.parentElement;
    return !(parent && getComputedStyle(parent).cursor === 'pointer'); // the outermost pointer region only
  });
  const txt = (el) => (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 90);
  const card = (el) => el.closest('[id^="card-"],[id^="group-"]')?.id || (el.closest('header') ? 'header' : 'page');
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

  function classify(el) {
    const tag = el.tagName.toLowerCase();
    const id = el.id;
    const cls = typeof el.className === 'string' ? el.className : '';
    const href = el.getAttribute('href');
    const t = txt(el);
    const c = card(el);
    if (tag === 'a' && cls.includes('skip-link')) return 'link:skip';
    if (tag === 'a' && id === 'mc-feedback-gh') return 'extlink:feedback-modal:github-issue';
    if (tag === 'a' && el.closest('#mc-feedback-status')) return 'extlink:feedback-status:github-issue';
    if (tag === 'a' && href && /^https?:\/\//.test(href)) return `extlink:${c}:${href}`;
    if (tag === 'a' && href === '#' && id) return `link:${id}`;
    if (tag === 'a' && href && href.startsWith('#')) return `anchor:${href}`;
    if (tag === 'a' && href) return `link:${c}:${href.split('?')[0]}:${slug(t)}`;
    if (id === 'suite-update-run') return 'btn:suite-update';
    if (id === 'suite-update-channel') return 'select:suite-update-channel';
    if (tag === 'label' && el.htmlFor === 'suite-update-channel') return 'label:suite-update-channel';
    if (id === 'brain-update') return 'btn:update-gong';
    if (id === 'freshness-pill') return 'btn:freshness';
    if (id === 'recheck-btn') return 'btn:recheck';
    if (id === 'theme-toggle') return 'btn:theme';
    if (cls.includes('bp-switch')) return 'btn:bp-switch';
    if (tag === 'input' && el.name === 'brain-profile') return `radio:profile:${el.value}`;
    if (tag === 'button' && el.closest('.bp-profile-actions')) return 'btn:profile-apply';
    if (tag === 'button' && el.closest('#bp-confirm-slot')) return `btn:bp-confirm:${slug(t)}`;
    if (tag === 'summary') {
      const d = el.closest('details');
      const owner = d?.id || el.closest('[id^="rec-"]')?.id || el.closest('.lesson-row') && `lesson-${el.closest('.lesson-row').querySelector('.lesson-switch')?.id}` || '';
      // counts in a summary ("The 3 rules already in force") change as the page is used; the key must not
      // textContent, not innerText: innerText depends on whether the fold is rendered at that instant, so
      // one summary got two keys ("task 2" open, "task2" collapsed by a repaint) and lost its ledger row.
      const st = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 90);
      return `summary:${c}:${owner}:${slug(st.replace(/\d+/g, 'n').replace(/\brules\b/gi, 'rule').replace(/\brecords\b/gi, 'record')).slice(0, 40)}`;
    }
    if (cls.includes('info-btn')) return `info:${c}:${slug(el.getAttribute('aria-label') || t)}`;
    if (tag === 'input' && cls.includes('inv-filter')) return 'input:inv-filter';
    if (tag === 'input' && cls.includes('lesson-switch')) return `checkbox:lesson:${id.replace(/^lsw-/, '')}`;
    if (tag === 'input' && cls.includes('cap-toggle')) return `checkbox:cap:${id}`;
    if (tag === 'input' && el.type === 'radio' && el.name.startsWith('seg-')) return `radio:${el.name.slice(4)}:${el.value}`;
    if (tag === 'input' && el.type === 'checkbox' && el.closest('.field')) return `checkbox:setting:${el.closest('.field').id.replace(/^field-/, '')}`;
    if (tag === 'input' && el.closest('.secret-input-row')) return 'input:secret';
    if (tag === 'button' && (el.closest('.secret-input-row') || el.closest('.secret-set-row'))) return `btn:secret:${slug(t)}`;
    if (tag === 'button' && el.type === 'submit' && el.closest('form.settings-form')) {
      const forms = [...document.querySelectorAll('form.settings-form')];
      return `btn:save:${forms.indexOf(el.closest('form'))}`;
    }
    // The receipt history card (console/receipts.js): an Undo for a change made earlier from this page.
    if (tag === 'button' && el.closest('#card-receipts')) return 'btn:receipt-undo';
    if (tag === 'button' && cls.includes('btn-undo') && el.closest('form.settings-form')) return `btn:save-undo:${[...document.querySelectorAll('form.settings-form')].indexOf(el.closest('form'))}`;
    if (tag === 'button' && cls.includes('btn-undo') && el.closest('[data-receipt-slot]')) {
      return `btn:slot-undo:${slug(el.closest('[data-receipt-slot]').getAttribute('data-receipt-slot') || 'slot')}`;
    }
    if (tag === 'button' && el.closest('#recs-batch')) return `btn:fixall:${slug(t).replace(/-\d+$/, '')}`;
    if (tag === 'button' && el.closest('article.rec')) return `btn:rec:${el.closest('article.rec').id}:${slug(t)}`;
    if (tag === 'button' && cls.includes('plan-action')) return `jump:plan:${slug(t)}`;
    if (tag === 'button' && (cls.includes('mh-enable') || el.closest('.mh-cta'))) return `btn:routing-cta:${slug(t)}`;
    if (tag === 'button' && cls.includes('adv-opt')) return `btn:adv:${slug(t)}`;
    if (tag === 'button' && cls.includes('cap-setting-jump')) return `jump:cap-setting:${el.closest('.cap-row')?.querySelector('.cap-name')?.firstChild?.textContent || ''}`;
    if (tag === 'button' && cls.includes('btn-fix')) return `jump:fix:${slug(t)}`;
    if (tag === 'button' && el.closest('.bp-parts')) return `jump:bp-parts:${slug(t)}`;
    if (tag === 'button' && /take me to it/i.test(t)) return 'jump:to-brain';
    if (tag === 'button' && /try again/i.test(t)) return `btn:retry:${c}`;
    if (id === 'ab-doorClose') return 'btn:door-close';
    if (cls.includes('ab-stat')) return `door:${id}`;
    if (cls.includes('ab-flow-hit')) return `door:${id}`;
    if (cls.includes('ab-row') && cls.includes('ab-lesson')) return `row:ab-lesson:${slug(t).slice(0, 30)}`;
    if (cls.includes('ab-chip') || cls.includes('ab-flow')) return `pointer:${slug(cls)}`;
    if (cls.includes('seg-lab')) { const i = el.closest('label')?.querySelector('input'); return `seglabel:${(i?.name || '').replace(/^seg-/, '')}:${i?.value}`; }
    if (tag === 'button' && cls.includes('view') && el.dataset.view) return `btn:scope-view:${el.dataset.view}`;
    if (tag === 'input' && id === 'search') return 'input:scope-search';
    if (tag === 'th' && el.dataset.key) return `th:scope-sort:${el.closest('table')?.id}:${el.dataset.key}`;
    if (tag === 'button' && /expand all|collapse all/i.test(t)) return 'btn:tips-expand-all';
    if (cls.includes('depth-head')) return `toggle:tips-depth:${slug(t).slice(0, 24)}`;
    if (tag === 'input' && el.type === 'checkbox' && el.closest('.row')) return `checkbox:mockup:${slug(el.closest('.row').innerText).slice(0, 30)}`;
    if (tag === 'button' && pageName === 'install-mockup.html') return `btn:mockup:${slug(t).replace(/-\d+-selected$/, '')}`;

    // ── Header, feedback modal & Command Deck controls (Fable 5.2 Overview + tabs) ──
    if (id === 'brain-status') return 'btn:brain-status';
    if (id === 'head-more') return 'btn:head-more';
    if (id === 'mc-feedback-open' || id === 'mc-feedback-open-foot') return `btn:feedback-open:${id}`;
    if (id === 'mc-feedback-close') return 'btn:feedback-close';
    if (el.hasAttribute('data-fb-cat')) return `btn:feedback-cat:${el.getAttribute('data-fb-cat')}`;
    if (el.hasAttribute('data-fb-persona')) return `btn:feedback-persona:${el.getAttribute('data-fb-persona')}`;
    if (id === 'mc-feedback-msg') return 'input:feedback-msg';
    if (id === 'mc-feedback-save') return 'btn:feedback-save';

    if (tag === 'button' && cls.includes('deck-tab') && el.dataset.tab) return `tab:deck:${el.dataset.tab}`;
    if (id === 'deck-tabs-more') return 'btn:deck-tabs-more';
    if (id === 'deck-mic-btn') return 'btn:deck-mic';
    if (id === 'deck-speak-btn') return 'btn:deck-speak';
    if (id === 'deck-pause-btn') return 'btn:deck-pause';
    if (tag === 'button' && cls.includes('deck-chip') && el.closest('.deck-quick-asks')) return `btn:voice-ask:${slug(t)}`;
    if (tag === 'button' && cls.includes('deck-chip') && el.closest('#rnb-whatsnew-tour')) return `btn:tour-chip:${slug(t)}`;
    if (tag === 'button' && el.closest('#pol-radar .pol-item-actions')) {
      return `btn:pol:${slug(el.closest('.pol-item')?.querySelector('.pol-area')?.textContent || 'item')}:${slug(t)}`;
    }
    if (tag === 'button' && cls.includes('ov-row-link') && el.closest('#pol-radar .pol-inspect')) {
      return `btn:pol-inspect-open:${slug(el.closest('.pol-item')?.querySelector('.pol-area')?.textContent || 'item')}`;
    }

    // ── Visual Stack (#card-visual-stack) ──
    if (tag === 'button' && el.closest('#card-visual-stack') && el.dataset.vscat) return `tab:vscat:${el.dataset.vscat}`;
    if (tag === 'button' && el.closest('#card-visual-stack') && el.closest('#vs-3d-drawer')) return 'btn:vs:close-3d';
    if (tag === 'button' && el.closest('#card-visual-stack')) {
      const vcard = el.closest('.vs-card')?.id || 'card';
      return `btn:vs:${vcard}:${slug(t)}`;
    }

    // ── Overview Hero, Ask Brain & answer drawer ──
    if (id === 'mc-mic-btn') return 'btn:ask-mic';
    if (id === 'mc-autospeak-btn') return 'btn:ask-autospeak';
    if (id === 'mc-stop-voice-btn') return 'btn:ask-stop-voice';
    if (id === 'mc-floating-stop-voice') return 'btn:ask-floating-stop-voice';
    if (id === 'mc-ans-speak-btn') return 'btn:ask-listen';
    if (el.hasAttribute('data-ask-journey')) return `btn:ask-journey:${slug(el.getAttribute('data-ask-journey'))}`;
    if (id === 'mc-browse-all-btn') return 'btn:ask-browse-all';
    if (id === 'mc-catalog-close') return 'btn:ask-catalog-close';
    if (id === 'mc-catalog-search') return 'input:ask-catalog-search';
    if (el.hasAttribute('data-catalog-engine')) return `tab:ask-catalog-engine:${el.getAttribute('data-catalog-engine')}`;
    if (el.hasAttribute('data-catalog-id')) return `btn:ask-catalog-item:${el.getAttribute('data-catalog-id')}`;
    if (cls.includes('mc-catalog-more')) return 'btn:ask-catalog-more';
    if (el.hasAttribute('data-compass-q')) return `btn:ask-compass:${slug(el.getAttribute('data-compass-q'))}`;
    if (id === 'mc-ask-input') return 'input:ask-brain';
    if (id === 'mc-ask-submit') return 'btn:ask-brain-submit';
    if (el.hasAttribute('data-ask-starter')) return `btn:ask-starter:${slug(t)}`;
    if (id === 'mc-eli15-toggle') return 'checkbox:ask-eli15';
    if (el.hasAttribute('data-mc-depth')) return `radio:ask-depth:${el.getAttribute('data-mc-depth')}`;
    if (tag === 'button' && cls.includes('mc-reset-btn')) return 'btn:ask-clear';
    if (id === 'mc-tier2-btn') return 'btn:ask-tier2';
    if (id === 'mc-copy-prompt-btn') return 'btn:ask-copy-prompt';
    if (el.hasAttribute('data-cli')) return `radio:ask-cli:${el.getAttribute('data-cli')}`;
    if (tag === 'button' && cls.includes('mc-miss-chip')) return `btn:ask-miss-chip:${slug(t)}`;
    if (tag === 'button' && cls.includes('mc-followup-chip')) return `btn:ask-followup:${slug(t)}`;
    if (tag === 'button' && el.closest('#mc-ask-answer') && (cls.includes('mc-copy-mini') || (cls.includes('btn-ghost') && /copy|copied/i.test(t)))) {
      const label = el.getAttribute('aria-label') || (/copied/i.test(t) ? 'copy' : t);
      return `btn:ask-copy:${slug(label)}`;
    }

    // ── Overview Sections: Pulse, First Questions, Proactivity Dial, MetaHarness, Proof, Doors, Brain Row, Star ──
    if (el.hasAttribute('data-pulse-tier')) return `radio:pulse-tier:${el.getAttribute('data-pulse-tier')}`;
    if (tag === 'button' && cls.includes('ov-q-tab') && el.dataset.ovQ) return `tab:ov-q:${el.dataset.ovQ}`;
    if (tag === 'button' && cls.includes('sig-row') && el.hasAttribute('data-ov-ask')) {
      return `btn:ov-sig:${slug(el.querySelector('.sig-tool')?.textContent || t)}`;
    }
    if (tag === 'button' && el.hasAttribute('data-go-tab')) {
      return `btn:go-tab:${el.getAttribute('data-go-tab')}:${el.getAttribute('data-go-target') || slug(t)}`;
    }
    if (cls.includes('ov-proof-go') && el.closest('#ov-proof-band')) {
      return `btn:ov-proof-go:${el.closest('[data-proof]')?.getAttribute('data-proof') || slug(t)}`;
    }
    if (cls.includes('ov-row-link') && el.closest('#ov-proof-band')) {
      return `btn:ov-proof-row:${el.closest('[data-proof]')?.getAttribute('data-proof') || 'row'}:${slug(t)}`;
    }
    if (cls.includes('mc-coach-dial')) return 'dial:proactivity';
    if (el.hasAttribute('data-proactivity-tier')) return `btn:proactivity-tier:${el.getAttribute('data-proactivity-tier')}`;
    if (id === 'rnb-proactive-video-thumb') return 'btn:proactive-video-open';
    if (id === 'rnb-proactive-video-close') return 'btn:proactive-video-close';
    if (el.hasAttribute('data-drill-tier')) return 'btn:proactivity-details';
    if (tag === 'button' && el.closest('.mc-coach-actions')) return 'btn:proactivity-hear';
    if (id === 'ov-mh-switch') return 'btn:ov-mh-switch';
    if (id === 'mh-tab-switch') return 'btn:mh-tab-switch';
    if (id === 'ov-brain-switch') return 'btn:ov-brain-switch';
    if (id === 'ov-brain-confirm-yes') return 'btn:ov-brain-confirm-yes';
    if (id === 'ov-brain-confirm-no') return 'btn:ov-brain-confirm-no';
    if (id === 'ov-aimds-switch') return 'btn:ov-aimds-switch';
    if (id === 'ov-aimds-confirm-yes') return 'btn:ov-aimds-confirm-yes';
    if (id === 'ov-aimds-confirm-no') return 'btn:ov-aimds-confirm-no';
    if (id === 'ov-aimds-verify') return 'btn:ov-aimds-verify';
    if (id === 'rnb-star-dismiss-btn') return 'btn:star-dismiss';
    if (cls.includes('ov-tip')) return `info:ov-tip:${c}:${slug(el.getAttribute('aria-label') || t)}`;

    // ── Mission Control & v5 All-views Cards ──
    if (id === 'mc-run-update-check') return 'btn:mc-update-check';
    if (tag === 'button' && cls.includes('mc-editor-tile')) return `btn:mc-editor:${el.dataset.editorId || slug(t)}`;
    if (tag === 'button' && cls.includes('mc-copy-mini') && el.closest('#card-update-cockpit')) return 'btn:mc-editor-copy';
    if (tag === 'button' && el.hasAttribute('data-radar-filter')) return `btn:radar-filter:${el.getAttribute('data-radar-filter')}`;
    if (tag === 'button' && el.hasAttribute('data-radar-ask')) return `btn:radar-ask:${el.getAttribute('data-radar-ask')}`;
    if (tag === 'button' && cls.includes('mc-radar-more')) return 'btn:radar-show-all';
    if (tag === 'button' && el.closest('.mc-radar-actions')) {
      const cardTitle = el.closest('.mc-radar-card')?.querySelector('.mc-radar-title')?.textContent || 'item';
      const s = slug(t);
      const actionSlug = /^(?:i-|hide-)?tech-trace/.test(s) ? 'tech-trace' : s === 'copied' ? 'copy-install-explore' : s;
      return `btn:radar-act:${slug(cardTitle)}:${actionSlug}`;
    }
    if (cls.includes('brain-svg-node') || (tag === 'g' && el.hasAttribute('data-node-id'))) {
      return `svgnode:${c}:${el.getAttribute('data-node-id') || slug(t)}`;
    }
    if (tag === 'button' && cls.includes('mc-step-card')) {
      return `btn:step-card:${c}:${el.getAttribute('data-step-for') || slug(t)}`;
    }
    if (tag === 'button' && el.hasAttribute('data-easy-skill')) return `btn:easy-skill:${el.getAttribute('data-easy-skill')}`;
    if (tag === 'button' && el.hasAttribute('data-easy-env')) return `btn:easy-env:${el.getAttribute('data-easy-env')}`;
    if (tag === 'button' && el.closest('#body-whats-inside .inside-foot')) return `btn:inside:${slug(t)}`;
    if (id === 'v5-intent-input') return 'input:v5-intent';
    if (id === 'v5-intent-btn') return 'btn:v5-intent-run';
    if (tag === 'button' && cls.includes('v5-copy-cmd')) return `btn:v5-copy-cmd:${slug(el.getAttribute('data-cmd') || t)}`;
    if (tag === 'button' && el.closest('#rnb-rupro-companion') && cls.includes('deck-chip')) return `btn:rupro-starter:${slug(t)}`;
    if (tag === 'button' && el.closest('#rnb-rupro-companion')) {
      return `btn:rupro:${slug(t).replace(/^(?:pause|resume|hear-george.*)/, 'hear-george')}`;
    }
    if (id === 'v5-checkpoint-btn') return 'btn:v5-checkpoint';
    if (id === 'v5-docs-btn') return 'btn:v5-docs';
    if (id === 'v5-clean-btn') return 'btn:v5-clean';
    if (tag === 'button' && el.closest('#rnb-routing-truth')) return `btn:routing-truth:${slug(t)}`;

    return `UNCLASSIFIED:${pageName}:${tag}.${slug(cls)}:${slug(t).slice(0, 30)}`;
  }

  const all = [...base.map((el) => ({ el, via: 'focusable' })), ...pointer.map((el) => ({ el, via: 'cursor-pointer' }))];
  const seen = new Map();
  return all.map(({ el, via }) => {
    let key = classify(el);
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    if (n > 1) key = `${key}#${n}`;
    const r = el.getBoundingClientRect();
    el.setAttribute('data-qa-key', key);
    return {
      key, via, tag: el.tagName.toLowerCase(), text: txt(el), href: el.getAttribute('href'),
      visible: !!(r.width || r.height), disabled: !!el.disabled, card: card(el),
    };
  });
}

/** Markdown ledger: one row per element, with the claim, the action, what was observed, a verdict. */
export function writeLedger(file, { rows, meta }) {
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 220);
  const counts = rows.reduce((acc, r) => { acc[r.verdict] = (acc[r.verdict] || 0) + 1; return acc; }, {});
  const lines = [
    '# RNBC coverage ledger',
    '',
    `Generated by \`tests/acceptance/rnbc-every-element.acceptance.test.mjs\` against an ISOLATED console (fixture HOME, two-store fixture KB — no private data), installed the way a customer gets it: \`npm pack\` → \`installConsoleRuntime()\` → \`<brainHome>/.console-runtime\`. ${meta.generatedAt}.`,
    '',
    `Elements found: **${meta.found}** · rows: **${rows.length}** · ${Object.entries(counts).map(([k, v]) => `${k}: **${v}**`).join(' · ')}`,
    '',
    'Verdicts: PASS = the action produced the stated effect (DOM + network + persisted state + consumer where one exists). FAIL = it did not. INERT = the element does nothing and is labelled as a preview/indicator. NOT-RENDERED = present in markup but hidden in this state (reason given).',
    '',
    '| # | page | element (semantic key) | what the UI says | action | observed | verdict |',
    '|---|---|---|---|---|---|---|',
    ...rows.map((r, i) => `| ${i + 1} | ${esc(r.page)} | \`${esc(r.key)}\` | ${esc(r.claim)} | ${esc(r.action)} | ${esc(r.observed)} | ${r.verdict} |`),
    '',
  ];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join('\n'));
}
