/* ============================================================================
   RuvNet Brain — Section 03 "Spotlight Theater" (runtime + drawing kit)
   ONE full-width <canvas class="sc-theater-canvas"> plays one capability at a
   time: a 15-second story in three 5-second acts (problem → mechanism → payoff).
   The 7 scenes live in concepts-cards-scenes.js (window.RNBCards.scenes); every
   scene is a PURE function of time, so the story can be scrubbed, replayed and
   jumped by act with no simulation state.
   - Tabs (role=tablist, ←/→/Home/End) pick the capability and restart at t = 0
   - Control bar: Play/Pause · Replay 15s · Auto-advance · Next Capability →,
     a seekable 15s progress bar, three act pills and a live one-line caption
   - This is a demo PLAYER, not page decoration: it plays by default, also under
     prefers-reduced-motion, and always offers Pause
   - Retina: backing store = CSS size × min(devicePixelRatio, 2)
   - Two virtual layouts: wide 960×~411 (stage ≥ 700 CSS px) and compact
     480×300 (phones / tablets). H.text floors every label at 11 CSS px (wide)
     or 10 CSS px (compact)
   - One rAF loop; stopped while paused, off-screen or in a hidden tab
   ============================================================================ */
(function () {
  "use strict";
  var NS = window.RNBCards = window.RNBCards || { scenes: {} };
  var DUR = 15, ACT = 5;
  var ORDER = ["truth", "routing", "sona", "aimds", "rvf", "agentdb", "ruflo"];
  var ACT_NAMES = ["The Problem", "The Mechanism", "The Payoff"];

  var COL = {
    amber: "#f0a830", gold: "#ffce6a", cyan: "#5ad6ff", green: "#5fd38a", red: "#ff6b5e",
    ink: "#ece8dc", ink2: "#c3c2b6", muted: "#8b8f9c", faint: "#5a5f6e", bg: "#070a0f"
  };
  var MONO = "'JetBrains Mono', ui-monospace, Menlo, monospace";
  var SANS = "'Hanken Grotesk', system-ui, -apple-system, sans-serif";

  /* ---------------- drawing kit shared by every scene ---------------- */
  var H = {
    COL: COL,
    clamp: function (x, a, b) { return Math.max(a === undefined ? 0 : a, Math.min(b === undefined ? 1 : b, x)); },
    lerp: function (a, b, t) { return a + (b - a) * t; },
    seg: function (t, a, b) { return Math.max(0, Math.min(1, (t - a) / (b - a))); },
    /* 0 → 1 over [a,b], hold, 1 → 0 over [c,d] */
    win: function (t, a, b, c, d) { return H.seg(t, a, b) * (1 - H.seg(t, c, d)); },
    ease: function (x) { x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
    out: function (x) { x = Math.max(0, Math.min(1, x)); return 1 - Math.pow(1 - x, 3); },
    inn: function (x) { x = Math.max(0, Math.min(1, x)); return x * x * x; },
    back: function (x) { x = Math.max(0, Math.min(1, x)); var c = 1.7; return x <= 0 ? 0 : 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); },
    /* deterministic pseudo-random in [0,1) — scenes stay pure functions of time */
    rnd: function (i) { var v = Math.sin(i * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); },
    rgba: function (hex, a) {
      var n = parseInt(hex.slice(1), 16);
      return "rgba(" + (n >> 16 & 255) + "," + (n >> 8 & 255) + "," + (n & 255) + "," + a + ")";
    },
    rr: function (c, x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2);
      c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
    },
    /* font size in virtual px, floored so it never renders below g.minPx CSS px */
    fs: function (g, size) { return Math.max(size, g.minPx / g.k); },
    text: function (g, s, x, y, o) {
      o = o || {}; var c = g.ctx, a = o.alpha === undefined ? 1 : o.alpha;
      if (a <= 0.01) return 0;
      c.font = (o.weight || 600) + " " + H.fs(g, o.size || 12.5) + "px " + (o.sans ? SANS : MONO);
      c.textAlign = o.align || "left"; c.textBaseline = o.base || "middle";
      c.globalAlpha = a;
      if (o.glow) { c.shadowColor = o.glow; c.shadowBlur = 12; }
      c.fillStyle = o.color || COL.ink; c.fillText(s, x, y);
      c.shadowBlur = 0; c.globalAlpha = 1;
      return c.measureText(s).width;
    },
    measure: function (g, s, size, sans, weight) {
      g.ctx.font = (weight || 600) + " " + H.fs(g, size || 12.5) + "px " + (sans ? SANS : MONO);
      return g.ctx.measureText(s).width;
    },
    /* typewriter: the first n characters of s, n driven by p in 0..1 */
    typed: function (s, p) { return s.slice(0, Math.round(s.length * H.clamp(p))); },
    /* rounded label pill centred on (x, y) */
    pill: function (g, s, x, y, o) {
      o = o || {}; var c = g.ctx, size = o.size || 12, fs = H.fs(g, size);
      var w = H.measure(g, s, size, false, 700) + fs * 1.4, h = fs * 1.9, a = o.alpha === undefined ? 1 : o.alpha;
      if (a <= 0.01) return w;
      var col = o.color || COL.green, x0 = o.align === "left" ? x : o.align === "right" ? x - w : x - w / 2;
      c.globalAlpha = a;
      if (o.glow) { c.shadowColor = col; c.shadowBlur = 16 * o.glow; }
      H.rr(c, x0, y - h / 2, w, h, h / 2);
      c.fillStyle = o.solid ? col : H.rgba(col, 0.14); c.fill(); c.shadowBlur = 0;
      if (!o.solid) { c.fillStyle = "rgba(7,10,15,0.82)"; c.fill(); c.fillStyle = H.rgba(col, 0.14); c.fill(); }
      c.lineWidth = 1; c.strokeStyle = H.rgba(col, 0.8); c.stroke();
      c.globalAlpha = 1;
      H.text(g, s, x0 + w / 2, y + 0.5, { size: size, weight: 700, color: o.solid ? COL.bg : col, align: "center", alpha: a });
      return w;
    },
    /* framed panel with a small mono title */
    panel: function (g, x, y, w, h, title, col, a) {
      var c = g.ctx; if (a <= 0.01) return;
      c.globalAlpha = a; H.rr(c, x, y, w, h, 12);
      c.fillStyle = "rgba(255,255,255,0.035)"; c.fill();
      c.strokeStyle = H.rgba(col, 0.38); c.lineWidth = 1; c.stroke(); c.globalAlpha = 1;
      if (title) H.text(g, title, x + 14, y + (g.m ? 17 : 18), { size: g.m ? 13.5 : 12, weight: 700, color: col, alpha: a });
    },
    glow: function (g, x, y, r, hex, a) {
      if (a <= 0.005 || r <= 0) return;
      var c = g.ctx, gr = c.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, H.rgba(hex, a)); gr.addColorStop(0.45, H.rgba(hex, a * 0.35)); gr.addColorStop(1, H.rgba(hex, 0));
      c.fillStyle = gr; c.fillRect(x - r, y - r, r * 2, r * 2);
    },
    dot: function (g, x, y, r, hex, a) {
      var c = g.ctx; a = a === undefined ? 1 : a; if (a <= 0.01) return;
      c.globalAlpha = a; c.beginPath(); c.arc(x, y, Math.max(0, r), 0, Math.PI * 2); c.fillStyle = hex; c.fill(); c.globalAlpha = 1;
    },
    ring: function (g, x, y, r, hex, w, a) {
      var c = g.ctx; a = a === undefined ? 1 : a; if (a <= 0.01 || r <= 0) return;
      c.globalAlpha = a; c.strokeStyle = hex; c.lineWidth = w || 1; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
    },
    line: function (g, pts, hex, w, a, dash) {
      var c = g.ctx; a = a === undefined ? 1 : a; if (a <= 0.01) return;
      c.globalAlpha = a; c.strokeStyle = hex; c.lineWidth = w || 1;
      if (dash) c.setLineDash(dash);
      c.beginPath(); c.moveTo(pts[0], pts[1]);
      for (var i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
      c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    },
    /* regular polygon path (hexagons, crystals) */
    poly: function (c, x, y, r, n, rot) {
      c.beginPath();
      for (var i = 0; i < n; i++) { var a = i / n * Math.PI * 2 + (rot || 0); c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
      c.closePath();
    },
    /* point on a quadratic bezier */
    qb: function (x0, y0, cx, cy, x1, y1, t) {
      var u = 1 - t; return [u * u * x0 + 2 * u * t * cx + t * t * x1, u * u * y0 + 2 * u * t * cy + t * t * y1];
    },
    /* point at distance d along a polyline [x0,y0,x1,y1,…]; null past the end */
    along: function (pts, d) {
      for (var i = 0; i < pts.length - 2; i += 2) {
        var dx = pts[i + 2] - pts[i], dy = pts[i + 3] - pts[i + 1], L = Math.hypot(dx, dy);
        if (d <= L) return [pts[i] + dx * d / L, pts[i + 1] + dy * d / L];
        d -= L;
      }
      return null;
    },
    pathLen: function (pts) {
      var L = 0; for (var i = 0; i < pts.length - 2; i += 2) L += Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]);
      return L;
    }
  };
  NS.H = H;

  var ACT_TINT = [COL.red, COL.cyan, COL.green];
  function paintBackdrop(g, t) {
    var c = g.ctx, W = g.W, HH = g.H;
    c.fillStyle = COL.bg; c.fillRect(0, 0, W, HH);
    var gr = c.createRadialGradient(W / 2, HH * 0.55, 10, W / 2, HH * 0.55, W * 0.62);
    gr.addColorStop(0, "rgba(22,28,38,0.9)"); gr.addColorStop(1, "rgba(7,10,15,0)");
    c.fillStyle = gr; c.fillRect(0, 0, W, HH);
    // a faint wash in the act's colour: red problem → cyan mechanism → green payoff
    for (var i = 0; i < 3; i++) {
      var a = H.win(t, i * ACT - 0.3, i * ACT + 0.5, (i + 1) * ACT - 0.3, (i + 1) * ACT + 0.5) * 0.06;
      if (i === 0) a = Math.max(a, (1 - H.seg(t, 4.7, 5.5)) * 0.06);
      if (i === 2) a = Math.max(a, H.seg(t, 9.7, 10.5) * 0.06);
      if (a > 0.004) { var w = c.createLinearGradient(0, 0, 0, HH); w.addColorStop(0, H.rgba(ACT_TINT[i], a)); w.addColorStop(0.6, H.rgba(ACT_TINT[i], 0)); c.fillStyle = w; c.fillRect(0, 0, W, HH); }
    }
    var step = g.m ? 20 : 24;
    c.fillStyle = "rgba(236,232,220,0.045)";
    for (var x = step / 2; x < W; x += step) for (var y = step / 2; y < HH; y += step) c.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
  }

  /* ---------------- theater ---------------- */
  function boot() {
    var root = document.getElementById("sc-theater");
    if (!root) return;
    var cv = root.querySelector(".sc-theater-canvas");
    var ctx = cv && cv.getContext && cv.getContext("2d");
    var stage = root.querySelector(".sc-theater-stage");
    var panel = root.querySelector(".sc-theater-panel");
    var tabs = Array.prototype.slice.call(root.querySelectorAll(".sc-theater-tab[data-cap]"));
    var acts = Array.prototype.slice.call(root.querySelectorAll(".sc-theater-act[data-act]"));
    var bar = root.querySelector(".sc-theater-progress");
    var fill = root.querySelector(".sc-theater-fill");
    var timeEl = root.querySelector(".sc-theater-time");
    var capEl = root.querySelector(".sc-theater-caption");
    var hintEl = root.querySelector(".sc-theater-hint");
    var titleEl = root.querySelector(".sc-theater-title");
    var takeEl = root.querySelector(".sc-theater-takeaway");
    var wiringBody = root.querySelector(".sc-theater-wiring-body");
    var playBtn = root.querySelector("[data-theater='play']");
    var playLabel = root.querySelector("[data-theater-play-label]");
    var replayBtn = root.querySelector("[data-theater='replay']");
    var autoBtn = root.querySelector("[data-theater='auto']");
    var nextBtn = root.querySelector("[data-theater='next']");
    var isStatic = !ctx || !stage;
    if (isStatic) root.classList.add("is-static");

    var S = { idx: 0, t: 0, playing: !isStatic, auto: !isStatic, visible: false, act: -1, wrapped: false, ping: 0, px: 0, py: 0 };
    var g = { ctx: ctx, k: 1, W: 960, H: 411, m: false, minPx: 11, dpr: 1 };
    function scene() { return NS.scenes[ORDER[S.idx]]; }

    function size() {
      if (isStatic) return false;
      var w = cv.clientWidth, h = cv.clientHeight;
      if (!w || !h) return false;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var bw = Math.round(w * dpr), bh = Math.round(h * dpr);
      if (cv.width !== bw) cv.width = bw;
      if (cv.height !== bh) cv.height = bh;
      g.m = w < 700; g.W = g.m ? 480 : 960; g.k = w / g.W; g.H = h / g.k; g.minPx = g.m ? 10 : 11; g.dpr = dpr;
      return true;
    }

    function draw() {
      if (isStatic || (!cv.width && !size())) return;
      var sc = scene(), c = ctx, s = g.dpr * g.k;
      c.setTransform(s, 0, 0, s, 0, 0);
      paintBackdrop(g, S.t);
      if (sc) { c.save(); sc.draw(g, S.t, H); c.restore(); }
      // soft fade at the natural loop seam during active playback (never hides paused/seeked frames)
      var scrub = root.classList.contains("is-scrubbing");
      var fadeOut = (S.playing && !scrub) ? H.seg(S.t, DUR - 0.4, DUR) : 0;
      var fadeIn = (S.playing && !scrub && S.wrapped) ? (1 - H.seg(S.t, 0, 0.35)) : 0;
      var veil = Math.max(fadeIn, fadeOut);
      if (veil > 0.004) { c.globalAlpha = veil; c.fillStyle = COL.bg; c.fillRect(0, 0, g.W, g.H); c.globalAlpha = 1; }
      if (S.ping > 0) {
        c.globalAlpha = S.ping; c.strokeStyle = H.rgba(COL.ink, 0.6); c.lineWidth = 1.2;
        c.beginPath(); c.arc(S.px, S.py, 10 + (1 - S.ping) * 40, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
      }
    }

    function fmt(t) { var s = Math.min(DUR, Math.floor(t)); return "0:" + (s < 10 ? "0" : "") + s; }
    function syncTime() {
      var act = Math.min(2, Math.floor(S.t / ACT)), sc = scene();
      if (fill) fill.style.transform = "scaleX(" + (S.t / DUR).toFixed(4) + ")";
      if (timeEl) { var tx = fmt(S.t) + " / 0:15"; if (timeEl.textContent !== tx) timeEl.textContent = tx; }
      if (act !== S.act) {
        S.act = act;
        root.setAttribute("data-act", String(act));
        acts.forEach(function (b, i) { b.classList.toggle("is-current", i === act); b.setAttribute("aria-pressed", i === act ? "true" : "false"); });
        if (capEl && sc) capEl.textContent = sc.captions[act];
      }
      if (bar) {
        var whole = String(Math.floor(S.t));
        if (bar.getAttribute("aria-valuenow") !== whole) {
          bar.setAttribute("aria-valuenow", whole);
          bar.setAttribute("aria-valuetext", whole + " of 15 seconds, act " + (act + 1) + ": " + ACT_NAMES[act]);
        }
      }
    }
    function syncControls() {
      if (playBtn) {
        // aria-pressed = "the story is playing"; the visible label names what a click does
        playBtn.setAttribute("aria-pressed", S.playing ? "true" : "false");
        playBtn.setAttribute("data-playing", S.playing ? "true" : "false");
        playBtn.setAttribute("aria-label", S.playing ? "Pause the animation" : "Play the animation");
      }
      if (playLabel) playLabel.textContent = S.playing ? "Pause" : "Play";
      if (autoBtn) autoBtn.setAttribute("aria-pressed", S.auto ? "true" : "false");
      if (hintEl) hintEl.textContent = S.playing ? "Click to pause" : "Click to play";
      root.classList.toggle("is-paused", !S.playing);
    }

    function select(i, opts) {
      opts = opts || {};
      S.idx = (i + ORDER.length) % ORDER.length; S.t = 0; S.act = -1; S.wrapped = Boolean(opts.wrap);
      var id = ORDER[S.idx], sc = scene();
      tabs.forEach(function (tb) {
        var on = tb.getAttribute("data-cap") === id;
        tb.setAttribute("aria-selected", on ? "true" : "false");
        tb.setAttribute("tabindex", on ? "0" : "-1");
        tb.classList.toggle("is-current", on);
        if (on) {
          if (panel) panel.setAttribute("aria-labelledby", tb.id);
          if (opts.focus) tb.focus();
          // keep the active tab in view inside the horizontally scrolling strip (never scrolls the page)
          var strip = tb.parentNode;
          if (strip && strip.scrollWidth > strip.clientWidth) {
            var target = tb.offsetLeft - (strip.clientWidth - tb.offsetWidth) / 2;
            strip.scrollLeft = Math.max(0, target);
          }
        }
      });
      root.setAttribute("data-cap", id);
      var src = root.querySelector("[data-cap-copy='" + id + "']");
      if (src) {
        var take = src.querySelector("[data-role='takeaway']"), wire = src.querySelector("[data-role='wiring']");
        if (titleEl) titleEl.innerHTML = "<b>" + (S.idx < 9 ? "0" : "") + (S.idx + 1) + "</b> " + (src.getAttribute("data-title") || "");
        if (takeEl && take) takeEl.innerHTML = take.innerHTML;
        if (wiringBody && wire) wiringBody.innerHTML = wire.innerHTML;
      }
      if (sc && stage) stage.setAttribute("aria-label", sc.label + " Activate to pause or play.");
      syncTime(); draw(); wake();
    }
    function seek(t) { S.t = H.clamp(t, 0, DUR - 0.001); S.wrapped = false; syncTime(); draw(); wake(); }
    function setPlaying(on) { if (isStatic) return; S.playing = on; syncControls(); if (on) wake(); else draw(); }
    function setAuto(on) { if (isStatic) return; S.auto = on; syncControls(); }

    /* ---- tabs: click + roving-tabindex arrow keys ---- */
    tabs.forEach(function (tb, i) {
      tb.addEventListener("click", function () { setAuto(false); select(i); if (!S.playing) setPlaying(true); });
      tb.addEventListener("keydown", function (ev) {
        var n = -1;
        if (ev.key === "ArrowRight" || ev.key === "ArrowDown") n = (i + 1) % tabs.length;
        else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") n = (i + tabs.length - 1) % tabs.length;
        else if (ev.key === "Home") n = 0;
        else if (ev.key === "End") n = tabs.length - 1;
        if (n < 0) return;
        ev.preventDefault(); setAuto(false); select(n, { focus: true }); if (!S.playing) setPlaying(true);
      });
    });

    /* ---- acts, transport ---- */
    acts.forEach(function (b) {
      b.addEventListener("click", function () { seek(Number(b.getAttribute("data-act")) * ACT); });
    });
    if (playBtn) playBtn.addEventListener("click", function () { setPlaying(!S.playing); });
    if (replayBtn) replayBtn.addEventListener("click", function () { seek(0); if (!S.playing) setPlaying(true); });
    if (autoBtn) autoBtn.addEventListener("click", function () { setAuto(!S.auto); });
    if (nextBtn) nextBtn.addEventListener("click", function () { select(S.idx + 1); if (!S.playing) setPlaying(true); });

    /* ---- progress bar: click, drag, keyboard ---- */
    if (bar) {
      var dragging = false;
      var at = function (ev) { var r = bar.getBoundingClientRect(); return r.width ? H.clamp((ev.clientX - r.left) / r.width) * DUR : 0; };
      bar.addEventListener("pointerdown", function (ev) {
        dragging = true; root.classList.add("is-scrubbing");
        try { bar.setPointerCapture(ev.pointerId); } catch (e) {}
        seek(at(ev)); ev.preventDefault();
      });
      bar.addEventListener("pointermove", function (ev) { if (dragging) seek(at(ev)); });
      var end = function () { dragging = false; root.classList.remove("is-scrubbing"); last = performance.now(); };
      bar.addEventListener("pointerup", end); bar.addEventListener("pointercancel", end);
      var STEP = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: ACT, PageDown: -ACT };
      bar.addEventListener("keydown", function (ev) {
        if (ev.key in STEP) seek(S.t + STEP[ev.key]);
        else if (ev.key === "Home") seek(0);
        else if (ev.key === "End") seek(DUR - 0.05);
        else return;
        ev.preventDefault();
      });
    }

    /* ---- the stage itself: click / Enter / Space = pause or play ---- */
    if (!isStatic) {
      stage.addEventListener("click", function (ev) {
        var r = cv.getBoundingClientRect();
        S.px = (ev.clientX - r.left) / g.k; S.py = (ev.clientY - r.top) / g.k; S.ping = 1;
        setPlaying(!S.playing);
        if (!S.playing) { S.ping = 0.75; draw(); S.ping = 0; }
      });
      stage.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); S.ping = 0; setPlaying(!S.playing); }
      });
    }

    /* ---- one loop: only while playing, on screen, tab visible ---- */
    var raf = 0, last = 0;
    function wake() {
      if (isStatic || raf || !S.playing || document.hidden || !S.visible) return;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }
    function loop(ts) {
      raf = 0;
      if (isStatic || !S.playing || document.hidden || !S.visible) return;
      var dt = Math.min(0.05, Math.max(0, (ts - last) / 1000)); last = ts;
      if (!root.classList.contains("is-scrubbing")) S.t += dt;
      if (S.t >= 0.35) S.wrapped = false;
      S.ping = Math.max(0, S.ping - dt * 2);
      if (S.t >= DUR) {
        if (S.auto) { select(S.idx + 1, { wrap: true }); raf = raf || requestAnimationFrame(loop); return; }
        S.t = S.t % DUR; S.act = -1; S.wrapped = true;
      }
      syncTime(); draw();
      raf = requestAnimationFrame(loop);
    }

    if (!isStatic) {
      if ("ResizeObserver" in window) new ResizeObserver(function () { if (size()) draw(); }).observe(cv);
      else window.addEventListener("resize", function () { if (size()) draw(); });
      if ("IntersectionObserver" in window) {
        new IntersectionObserver(function (ents) { S.visible = ents[0].isIntersecting; wake(); }, { rootMargin: "80px 0px" }).observe(stage);
      } else S.visible = true;
      document.addEventListener("visibilitychange", wake);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
      root.classList.add("is-live");
      size();
    }
    syncControls(); select(0);
    // small handle for QA and for linking straight to a moment in a story
    NS.theater = { select: select, seek: seek, setPlaying: setPlaying, setAuto: setAuto, state: S, order: ORDER };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
