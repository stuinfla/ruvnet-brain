/* ============================================================================
   RuvNet Brain — the 7 Spotlight Theater scenes (drawn by concepts-cards.js)
   Each scene: { label, captions: [act1, act2, act3], draw(g, t, H) }
   draw() is a PURE function of t (0..15s): Act 1 0–5 the problem, Act 2 5–10 the
   mechanism, Act 3 10–15 the payoff — so the runtime can scrub, replay and jump.
   g = { ctx, W, H, m, k }: virtual stage W×H — wide 960×~411, or compact
   (g.m) 480×300 on phones. Everything is placed as a fraction of W/H; keep
   drawings inside ~9%..91% of H so nothing touches the frame.
   Grounding: RvfStore → ruvector/crates/rvf/rvf-runtime/src/store.rs (crate names
   in scene 01 are real members of ruvector/crates/rvf/); cheapest-sufficient
   routing → metaharness/packages/router; queen + specialist workers →
   ruflo/.claude/agents/hive-mind/queen-coordinator.md; shared store → .swarm/memory.db.
   Numbers shown are the ones already stated on the page.
   ============================================================================ */
(function () {
  "use strict";
  var NS = window.RNBCards = window.RNBCards || { scenes: {} };
  var S = NS.scenes = NS.scenes || {};
  var PI = Math.PI;

  /* ---------- 01 · Code-Verified Truth ---------- */
  var CRATES = ["rvf-index", "rvf-wire", "rvf-quant", "rvf-runtime", "rvf-crypto"], HIT = 3;
  S.truth = {
    label: "Animation: an agent invents an API that does not exist, RuvNet Brain scans the live crates with search_ruvnet, and the answer comes back cited to crates/rvf/rvf-runtime/src/store.rs.",
    captions: [
      "With no grounding, the agent invents an API that does not exist.",
      "RuvNet Brain runs search_ruvnet across the live crates and locks onto the real source.",
      "The answer comes back cited to the exact file: verified, runnable, first pass."
    ],
    draw: function (g, t, H) {
      var c = g.ctx, K = H.COL, W = g.W, HH = g.H, m = g.m, F = m ? 13.5 : 14;
      var y0 = HH * (m ? 0.12 : 0.14), hh = HH * (m ? 0.76 : 0.72);
      var RA = m ? [20, y0, 440, hh] : [28, y0, 300, hh];
      var RB = m ? RA : [344, y0, 210, hh];
      var RC = m ? RA : [570, y0, 362, hh];
      var aA, aB, aC, gB = 0, gC = 0;
      if (m) {
        aA = 1 - H.seg(t, 4.6, 5.0); aB = H.win(t, 5.0, 5.4, 9.6, 10.0); aC = H.seg(t, 10.0, 10.4);
      } else {
        aA = 1 - 0.45 * H.seg(t, 5.0, 6.0); aB = H.seg(t, 4.9, 5.6) * (1 - 0.4 * H.seg(t, 10.2, 11)); aC = H.seg(t, 9.8, 10.5);
        gB = (1 - H.seg(t, 4.9, 5.6)) * 0.28; gC = (1 - H.seg(t, 9.8, 10.5)) * 0.28; // what is coming, as a ghost
      }

      /* A — the ungrounded agent */
      if (aA > 0.01) {
        var x = RA[0], y = RA[1], lh = m ? 27 : 36, ty = y + (m ? 50 : 72);
        H.panel(g, x, y, RA[2], RA[3], "AGENT · NO GROUNDING", K.amber, aA);
        var l1 = "> import { RvfClient }", l2 = "> RvfClient.connect()";
        H.text(g, H.typed(l1, H.seg(t, 0.4, 1.4)), x + 16, ty, { size: F, color: K.ink2, alpha: aA });
        var w2 = H.text(g, H.typed(l2, H.seg(t, 1.6, 2.6)), x + 16, ty + lh, { size: F, color: t > 2.9 ? K.red : K.ink2, alpha: aA });
        var err = H.seg(t, 2.9, 3.2);
        if (err > 0) {
          c.globalAlpha = aA * 0.16 * err * (0.75 + 0.25 * Math.sin(t * 9)); H.rr(c, x + 10, ty + lh * 2 - 12, RA[2] - 20, 24, 5); c.fillStyle = K.red; c.fill(); c.globalAlpha = 1;
          H.text(g, "✗ connect() is not a function", x + 16, ty + lh * 2, { size: F, color: K.red, alpha: aA * err });
        }
        if (t > 10 && !m) H.line(g, [x + 16, ty + lh, x + 16 + w2, ty + lh], K.red, 1.6, aA);
        H.pill(g, "HALLUCINATED API", x + 16, ty + lh * 3 + 8, { color: K.red, align: "left", size: m ? 13.5 : 12, alpha: aA * H.out(H.seg(t, 3.4, 3.8)) });
        H.text(g, "×38 retries · quota 11%", x + 16, ty + lh * 4 + 12, { size: F, color: K.amber, alpha: aA * H.seg(t, 4.0, 4.4) });
      }

      /* B — search_ruvnet scans the real crates */
      if (gB > 0.01) H.panel(g, RB[0], RB[1], RB[2], RB[3], "search_ruvnet", K.cyan, gB);
      if (aB > 0.01) {
        var bx = RB[0], by = RB[1], bw = RB[2], rh = m ? 25 : 34, r0 = by + (m ? 66 : 94), lt = t - 5;
        H.panel(g, bx, by, bw, RB[3], "search_ruvnet", K.cyan, aB);
        H.text(g, "213+ live RVF stores", bx + 14, by + (m ? 38 : 44), { size: m ? 13.5 : 12, color: K.muted, alpha: aB });
        // scan head: down the list, then back up to settle on the real crate
        var sp = lt < 2.4 ? H.lerp(-0.5, 4.5, H.ease(H.seg(lt, 0.6, 2.4))) : H.lerp(4.5, HIT, H.ease(H.seg(lt, 2.4, 3.3)));
        var locked = H.seg(lt, 3.3, 3.6);
        CRATES.forEach(function (name, i) {
          var ry = r0 + i * rh, near = Math.max(0, 1 - Math.abs(sp - i)) * (1 - locked), hit = i === HIT ? locked : 0;
          if (hit > 0) { c.globalAlpha = aB * 0.2 * hit; H.rr(c, bx + 8, ry - rh / 2 + 2, bw - 16, rh - 4, 6); c.fillStyle = K.green; c.fill(); c.globalAlpha = 1; }
          H.text(g, name, bx + 16, ry, { size: F, color: hit > 0.5 ? K.green : near > 0.4 ? K.ink : K.ink2, alpha: aB * (i === HIT ? 1 : 1 - 0.55 * locked), glow: hit > 0.5 ? K.green : null });
          if (hit > 0) H.text(g, "✓", bx + bw - 16, ry, { size: F + 1, weight: 800, color: K.green, align: "right", alpha: aB * hit });
        });
        if (lt > 0.6 && locked < 1) {
          var sy = r0 + sp * rh, sa = aB * (1 - locked) * H.seg(lt, 0.6, 0.9);
          var gr = c.createLinearGradient(0, sy - 22, 0, sy + 2);
          gr.addColorStop(0, "rgba(90,214,255,0)"); gr.addColorStop(1, "rgba(90,214,255,0.2)");
          c.globalAlpha = sa; c.fillStyle = gr; c.fillRect(bx + 6, sy - 22, bw - 12, 24); c.globalAlpha = 1;
          H.line(g, [bx + 6, sy, bx + bw - 6, sy], "#e9fbff", 1.6, sa * 0.95);
          H.glow(g, bx + 6, sy, 14, K.cyan, 0.8 * sa); H.glow(g, bx + bw - 6, sy, 14, K.cyan, 0.8 * sa);
        }
        H.pill(g, m ? "LIVE SOURCE LOCKED" : "SOURCE LOCKED", bx + bw / 2, by + RB[3] - (m ? 22 : 30), { color: K.cyan, size: m ? 13.5 : 12, alpha: aB * H.out(H.seg(lt, 3.7, 4.1)), glow: 0.5 });
      }

      /* C — the grounded, cited answer */
      if (gC > 0.01) H.panel(g, RC[0], RC[1], RC[2], RC[3], "GROUNDED ANSWER", K.green, gC);
      if (aC > 0.01) {
        var cx = RC[0], cy = RC[1], l3 = t - 10, ch = m ? 28 : 40, c0 = cy + (m ? 56 : 76);
        H.panel(g, cx, cy, RC[2], RC[3], "GROUNDED ANSWER", K.green, aC);
        var pulse = 0.5 + 0.5 * Math.sin(t * 4);
        H.pill(g, "VERIFIED ✓", cx + 16, c0, { color: K.green, align: "left", size: m ? 13.5 : 12, alpha: aC * H.out(H.seg(l3, 0.4, 0.8)), glow: pulse * H.seg(l3, 0.8, 1.2) });
        H.text(g, H.typed("crates/rvf/rvf-runtime/src/store.rs", H.seg(l3, 0.8, 1.9)), cx + 16, c0 + ch, { size: F, weight: 700, color: K.green, alpha: aC, glow: K.green });
        H.text(g, H.typed("use rvf_runtime::RvfStore;", H.seg(l3, 2.0, 2.8)), cx + 16, c0 + ch * 2, { size: F, color: K.ink, alpha: aC });
        H.text(g, "runnable · first pass · 0 retries", cx + 16, c0 + ch * 3, { size: F, color: K.ink2, alpha: aC * H.seg(l3, 3.0, 3.4) });
        H.pill(g, "CITED · 262ms", cx + 16, c0 + ch * 4 + 2, { color: K.cyan, align: "left", size: m ? 13.5 : 12, alpha: aC * H.out(H.seg(l3, 3.5, 3.9)) });
      }

      /* wide stage: the question and the answer travel between the three zones */
      if (!m) {
        var my = y0 + hh / 2, hop = function (a, b, p, col) {
          if (p <= 0 || p >= 1) return;
          var hx = H.lerp(a, b, H.ease(p)); H.glow(g, hx, my, 18, col, 0.9); H.dot(g, hx, my, 4, "#ffffff", 1);
        };
        H.line(g, [RA[0] + RA[2] + 6, my, RB[0] - 6, my], K.cyan, 1, 0.35 * H.seg(t, 4.6, 5.2), [3, 5]);
        H.line(g, [RB[0] + RB[2] + 6, my, RC[0] - 6, my], K.green, 1, 0.35 * H.seg(t, 9.4, 10), [3, 5]);
        hop(RA[0] + RA[2], RB[0], H.seg(t, 4.7, 5.3), K.cyan);
        hop(RB[0] + RB[2], RC[0], H.seg(t, 9.5, 10.1), K.green);
      }
    }
  };

  /* ---------- 02 · MetaHarness Routing ---------- */
  var TRIVIAL = ["fix typo", "rename var", "list files"];
  S.routing = {
    label: "Animation: every prompt, even a typo fix, burns the heaviest model until a MetaHarness prism splits routine work to a fast rail and heavy work to a deep rail, raising a 3.8× quota runway gauge.",
    captions: [
      "Every prompt, even a typo fix, burns your heaviest model. The weekly quota drains.",
      "MetaHarness splits the stream in two stages: routine work to a fast model, hard problems to the deep one.",
      "Same work, same seat: a 3×–5× longer quota runway with the warm cache intact."
    ],
    draw: function (g, t, H) {
      var c = g.ctx, K = H.COL, W = g.W, HH = g.H, m = g.m, F = m ? 13.5 : 12.5;
      var cy = HH * 0.5, x0 = W * 0.04, px = W * (m ? 0.36 : 0.34), nx = W * (m ? 0.66 : 0.62), dy = HH * (m ? 0.24 : 0.26);
      var gx = W * (m ? 0.87 : 0.85), kx = px + (nx - px) * 0.38, v = W * 0.42;
      var UP = [x0, cy, px, cy, kx, cy - dy, nx, cy - dy], DN = [x0, cy, px, cy, kx, cy + dy, nx, cy + dy];
      var LU = H.pathLen(UP), tPrism = (px - x0) / v, ON = 5.5;
      var prism = H.back(H.seg(t, 5.0, 5.8)), a2 = H.seg(t, 5.0, 5.8);

      // lanes
      H.line(g, [x0, cy, px, cy], "rgba(236,232,220,0.2)", 1, 1, [3, 5]);
      H.line(g, UP.slice(2), K.amber, 2, 0.5);
      H.line(g, DN.slice(2), K.cyan, 2, 0.12 + 0.4 * a2);
      H.text(g, "PROMPTS", x0, cy - (m ? 20 : 22), { size: m ? 13.5 : 12, color: K.muted });

      // model nodes
      var burn = (1 - a2) * (0.55 + 0.25 * Math.sin(t * 7));
      H.glow(g, nx + 16, cy - dy, m ? 36 : 58, burn > 0.05 ? K.red : K.amber, 0.25 + burn * 0.6);
      H.ring(g, nx + 16, cy - dy, m ? 11 : 17, K.amber, 2, 1); H.dot(g, nx + 16, cy - dy, m ? 4 : 6.5, K.gold, 1);
      H.text(g, "OPUS · deep", nx + 16, cy - dy - (m ? 24 : 34), { size: F, weight: 700, color: K.amber, align: "center" });
      H.glow(g, nx + 16, cy + dy, m ? 30 : 52, K.cyan, 0.3 * a2);
      H.ring(g, nx + 16, cy + dy, m ? 11 : 17, K.cyan, 2, 0.3 + 0.7 * a2); H.dot(g, nx + 16, cy + dy, m ? 4 : 6.5, K.cyan, 0.3 + 0.7 * a2);
      H.text(g, m ? "HAIKU · fast" : "HAIKU / FLASH · fast", nx + 16, cy + dy + (m ? 24 : 34), { size: F, weight: 700, color: K.cyan, align: "center", alpha: 0.35 + 0.65 * a2 });

      // the prism (Act 2 onward); before it, an empty slot
      var pr = m ? 28 : 50;
      if (a2 < 1) {
        c.globalAlpha = (1 - a2) * 0.5; c.setLineDash([3, 4]); c.strokeStyle = "rgba(236,232,220,0.5)"; c.lineWidth = 1;
        c.beginPath(); c.arc(px, cy, pr * 0.7, 0, PI * 2); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
        H.text(g, "no router", px + 6, cy + pr + 20, { size: m ? 13.5 : 12, color: K.muted, align: "right", alpha: 1 - a2 });
      }
      if (prism > 0) {
        c.save(); c.translate(px, cy); c.scale(prism, prism);
        c.beginPath(); c.moveTo(0, -pr); c.lineTo(pr, pr * 0.78); c.lineTo(-pr, pr * 0.78); c.closePath();
        var gr = c.createLinearGradient(-pr, -pr, pr, pr);
        gr.addColorStop(0, "rgba(90,214,255,0.34)"); gr.addColorStop(0.5, "rgba(236,232,220,0.1)"); gr.addColorStop(1, "rgba(240,168,48,0.32)");
        c.fillStyle = "rgba(7,10,15,0.85)"; c.fill(); c.fillStyle = gr; c.fill(); c.strokeStyle = "rgba(236,232,220,0.7)"; c.lineWidth = 1.3; c.stroke();
        c.restore();
        H.glow(g, px, cy, pr * 1.5, K.ink, 0.1 * a2);
        H.text(g, "MetaHarness", px + 6, cy + pr + 20, { size: F, weight: 700, color: K.ink, align: "right", alpha: a2 });
        if (!m) H.text(g, "2-stage router", px + 6, cy + pr + 39, { size: 12, color: K.muted, align: "right", alpha: a2 });
      }

      // prompt packets — deterministic stream
      for (var i = 0; i < 62; i++) {
        var ti = i * 0.3 - 1.2, d = (t - ti) * v;
        if (d < 0 || d > LU) continue;
        var routed = ti + tPrism >= ON, heavy = H.rnd(i + 1) < 0.22, up = !routed || heavy;
        var pt = H.along(up ? UP : DN, d); if (!pt) continue;
        var past = d > px - x0;
        if (heavy) {
          var hw = m ? 18 : 26, hh2 = m ? 9 : 12;
          H.glow(g, pt[0], pt[1], hw, K.amber, 0.45);
          H.rr(c, pt[0] - hw / 2, pt[1] - hh2 / 2, hw, hh2, hh2 / 2); c.fillStyle = K.gold; c.fill();
        } else {
          var col = !past ? K.ink2 : up ? K.red : K.cyan;
          if (past) H.glow(g, pt[0], pt[1], m ? 10 : 14, col, 0.4);
          H.dot(g, pt[0], pt[1], m ? 3.6 : 5, col, 1);
          // Act 1: name a few of the trivial tasks being overpaid for
          if (!m && !routed && !past && i % 3 === 0 && ti > -0.6) H.text(g, TRIVIAL[(i / 3) % 3 | 0], pt[0], pt[1] + 20, { size: 12, color: K.muted, align: "center", alpha: H.win(d, 10, 60, px - x0 - 70, px - x0 - 20) });
        }
      }

      // gauge: weekly quota draining (Act 1) → quota runway climbing (Acts 2–3)
      var R = m ? 31 : 58, A0 = PI * 0.75, SW = PI * 1.5, gA = 1 - H.seg(t, 5.3, 5.7), gB = H.seg(t, 5.7, 6.1);
      var q = H.lerp(100, 11, H.ease(H.seg(t, 0.5, 4.3))), run = 1 + 2.8 * H.ease(H.seg(t, 6.0, 12.0));
      c.lineCap = "round"; c.lineWidth = m ? 5 : 9;
      c.strokeStyle = "rgba(236,232,220,0.1)"; c.beginPath(); c.arc(gx, cy, R, A0, A0 + SW); c.stroke();
      if (gA > 0) {
        c.globalAlpha = gA; c.strokeStyle = q < 35 ? K.red : K.amber; c.beginPath(); c.arc(gx, cy, R, A0, A0 + SW * q / 100); c.stroke(); c.globalAlpha = 1;
        H.glow(g, gx, cy, R * 1.5, K.red, gA * (q < 35 ? 0.22 + 0.12 * Math.sin(t * 8) : 0));
        H.text(g, Math.round(q) + "%", gx, cy - 1, { size: m ? 15 : 25, weight: 800, color: q < 35 ? K.red : K.ink, align: "center", alpha: gA });
        H.text(g, "QUOTA", gx, cy + R + (m ? 16 : 24), { size: m ? 13.5 : 12.5, weight: 700, color: q < 35 ? K.red : K.muted, align: "center", alpha: gA });
      }
      if (gB > 0) {
        var gg = c.createLinearGradient(gx - R, 0, gx + R, 0); gg.addColorStop(0, K.cyan); gg.addColorStop(1, K.green);
        c.globalAlpha = gB; c.strokeStyle = gg; c.beginPath(); c.arc(gx, cy, R, A0, A0 + SW * H.clamp(run / 5)); c.stroke(); c.globalAlpha = 1;
        var done = H.seg(t, 11.6, 12.2);
        H.glow(g, gx, cy, R * 1.7, K.green, gB * (0.1 + done * (0.18 + 0.08 * Math.sin(t * 4))));
        H.text(g, run.toFixed(1) + "×", gx, cy - 1, { size: m ? 15 : 25, weight: 800, color: K.ink, align: "center", alpha: gB });
        H.text(g, "RUNWAY", gx, cy + R + (m ? 16 : 24), { size: m ? 13.5 : 12.5, weight: 700, color: K.green, align: "center", alpha: gB });
        if (t > 12) { var rp = ((t - 12) % 1.5) / 1.5; H.ring(g, gx, cy, R + 8 + rp * (m ? 16 : 26), K.green, 1.2, (1 - rp) * 0.5); }
      }
      c.lineCap = "butt";

      // the story beat, bottom-left
      var by = HH * 0.88;
      H.pill(g, "OPUS BUDGET BURNED", x0, by, { color: K.red, align: "left", size: m ? 13.5 : 12, alpha: H.win(t, 3.4, 3.8, 4.7, 5.1) });
      H.pill(g, m ? "2-STAGE SPLIT" : "ROUTINE → FAST · HARD → DEEP", x0, by, { color: K.cyan, align: "left", size: m ? 13.5 : 12, alpha: H.win(t, 6.4, 6.8, 9.6, 10) });
      H.pill(g, m ? "3×–5× QUOTA RUNWAY" : "3×–5× QUOTA RUNWAY · ~95% WARM CACHE", x0, by, { color: K.green, align: "left", size: m ? 13.5 : 12, alpha: H.out(H.seg(t, 10.4, 10.9)), glow: 0.5 });
    }
  };

  /* ---------- 03 · Self-Learning (SONA) ---------- */
  S.sona = {
    label: "Animation: the same fix is forgotten day after day until SONA captures the lesson and EWC++ locks it in a memory ring; the next attempt passes straight through in under 0.05 milliseconds.",
    captions: [
      "Day after day the agent hits the same wall. Yesterday's fix is already forgotten.",
      "SONA distils the solved task into a pattern and EWC++ locks it in without erasing older lessons.",
      "Next time the pattern is already there: the task sails straight through in under 0.05ms."
    ],
    draw: function (g, t, H) {
      var c = g.ctx, K = H.COL, W = g.W, HH = g.H, m = g.m, F = m ? 13.5 : 12.5;
      var Y = HH * 0.62, xs = W * 0.06, GX = W * 0.6, TX = W * 0.92, RX = W * 0.34, RY = HH * 0.27;
      var bh = m ? 40 : 78, rx = m ? 46 : 92, ry = m ? 14 : 26, sr = m ? 5 : 7;
      var locked = H.seg(t, 8.2, 8.6), open = H.ease(H.seg(t, 9.0, 9.6)), a2 = H.seg(t, 5.0, 5.6);

      H.line(g, [xs, Y, TX - 12, Y], "rgba(236,232,220,0.16)", 1, 1, [3, 6]);
      var day = t < 2.4 ? 1 : t < 5 ? 2 : t < 10 ? 3 : 4;
      H.text(g, "DAY " + day, xs, Y - (m ? 22 : 24), { size: m ? 13.5 : 12, weight: 700, color: day === 4 ? K.green : K.muted });

      // memory ring: empty in Act 1, SONA + EWC++ from Act 2
      c.globalAlpha = 1; c.lineWidth = 1.4 + locked * 1.2; c.strokeStyle = H.rgba(K.gold, 0.2 + a2 * 0.3 + locked * 0.45);
      if (a2 < 1) c.setLineDash([4, 5]);
      c.beginPath(); c.ellipse(RX, RY, rx, ry, 0, 0, PI * 2); c.stroke(); c.setLineDash([]);
      H.glow(g, RX, RY, rx * 1.3, K.gold, 0.2 * locked);
      H.text(g, "no memory", RX, RY, { size: m ? 13.5 : 12, color: K.muted, align: "center", alpha: 1 - a2 });
      H.text(g, "SONA", RX, RY, { size: m ? 13.5 : 15, weight: 800, color: K.gold, align: "center", alpha: a2 * (0.6 + 0.4 * locked) });
      H.pill(g, "EWC++ LOCKED", RX, RY + ry + (m ? 22 : 26), { color: K.gold, size: m ? 13.5 : 12, alpha: H.out(locked), glow: 0.4 });
      // older lessons already on the ring keep orbiting untouched (EWC++)
      function crystal(px, py, s, col, a) {
        if (a <= 0.01) return;
        H.glow(g, px, py, s * 2.6, col, 0.7 * a);
        c.globalAlpha = a; c.beginPath(); c.moveTo(px, py - s); c.lineTo(px + s * 0.72, py); c.lineTo(px, py + s); c.lineTo(px - s * 0.72, py); c.closePath();
        c.fillStyle = col; c.fill(); c.globalAlpha = 1;
      }
      [0, 2.1].forEach(function (ph) { var an = t * 0.9 + ph; crystal(RX + rx * Math.cos(an), RY + ry * Math.sin(an), sr, K.amber, a2 * 0.75); });

      // barrier → gate
      var barCol = t > 8.8 ? K.green : K.red, gap = bh * 0.62 * open;
      function hitAt(tt) { return Math.max(0, 1 - Math.abs(t - tt) * 3.5); }
      var hitF = Math.max(hitAt(1.6), hitAt(3.8), hitAt(6.5));
      c.globalAlpha = 0.4 + hitF * 0.5; c.fillStyle = H.rgba(barCol, 0.35); c.strokeStyle = barCol; c.lineWidth = 1;
      c.fillRect(GX - 5, Y - bh, 10, bh - gap); c.strokeRect(GX - 5, Y - bh, 10, bh - gap);
      c.fillRect(GX - 5, Y + gap, 10, bh - gap); c.strokeRect(GX - 5, Y + gap, 10, bh - gap);
      c.globalAlpha = 1;
      H.glow(g, GX, Y, 44, K.red, hitF * 0.7);

      // target
      var arrive = H.seg(t, 11.7, 11.9);
      H.ring(g, TX, Y, m ? 9 : 15, arrive > 0 ? K.green : "rgba(236,232,220,0.4)", 1.6, 1);
      H.glow(g, TX, Y, 44, K.green, arrive * 0.55);

      // a failed attempt: run in, hit, deflect; the lesson evaporates (Act 1) or is captured (Act 2)
      function attempt(st, keep) {
        var hit = st + 1.2, lt = t - st;
        if (lt < 0 || lt > 4.2) return;
        if (t < hit) {
          var q = H.seg(t, st, hit), sx = H.lerp(xs + 6, GX - 10, H.inn(q) * 0.6 + q * 0.4);
          H.glow(g, sx, Y, sr * 4, K.amber, 0.7); H.dot(g, sx, Y, sr, K.amber, 1);
        } else if (t < hit + 0.7) {
          var d = H.out(H.seg(t, hit, hit + 0.7));
          H.glow(g, H.lerp(GX - 10, GX - 74, d), H.lerp(Y, Y + bh * 0.8, d), 16, K.red, 0.7 * (1 - d));
          H.dot(g, H.lerp(GX - 10, GX - 74, d), H.lerp(Y, Y + bh * 0.8, d), sr, K.red, 1 - d);
        }
        H.pill(g, "MISS", GX, Y + bh + (m ? 20 : 24), { color: K.red, size: m ? 13.5 : 12, alpha: H.win(t, hit, hit + 0.15, hit + 0.9, hit + 1.2) });
        if (t > hit + 0.1 && !keep) {
          // the lesson rises… and fades: nothing was keeping it
          var u = H.seg(t, hit + 0.1, hit + 1.3), fx = H.lerp(GX, RX, 0.35 * H.out(u)), fy = H.lerp(Y - bh, RY, 0.35 * H.out(u));
          crystal(fx, fy, sr + 1, u > 0.55 ? K.faint : K.gold, 1 - H.seg(u, 0.75, 1));
          H.text(g, "forgotten", fx, fy - (m ? 17 : 19), { size: m ? 13.5 : 12, color: K.muted, align: "center", alpha: H.win(u, 0.4, 0.6, 0.85, 1) });
        }
      }
      attempt(0.4, false); attempt(2.6, false); attempt(5.3, true);

      // Act 2: the lesson crystal spirals into the ring and locks
      if (t > 6.6) {
        var lp = H.ease(H.seg(t, 6.6, 8.2)), ang = t * 2.0, kx2, ky2;
        if (lp < 1) {
          var p = H.qb(GX, Y - bh, W * 0.5, HH * 0.08, RX + rx * Math.cos(ang), RY + ry * Math.sin(ang), lp);
          kx2 = p[0] + Math.sin(lp * 12) * 7 * (1 - lp); ky2 = p[1];
        } else { kx2 = RX + rx * Math.cos(ang); ky2 = RY + ry * Math.sin(ang); }
        crystal(kx2, ky2, m ? 7 : 10, K.gold, 1);
      }

      // Act 3: attempts carry the ring's resonance and sail through
      function pass(st, dur) {
        if (t < st || t > st + dur + 0.25) return;
        var x2 = H.lerp(xs + 6, TX, H.ease(H.seg(t, st, st + dur)));
        H.glow(g, x2, Y, sr * 5, K.green, 0.75);
        c.globalAlpha = 0.75; c.strokeStyle = K.gold; c.lineWidth = 1; c.beginPath(); c.ellipse(x2, Y, sr * 2.4, sr * 0.9, 0, 0, PI * 2); c.stroke(); c.globalAlpha = 1;
        H.dot(g, x2, Y, sr, K.green, 1);
      }
      pass(10.3, 1.5); pass(12.4, 0.8); pass(13.5, 0.7);
      H.pill(g, "<0.05ms · LEARNED", W * 0.96, Y - (m ? 58 : 56), { color: K.green, align: "right", size: m ? 13.5 : 12, alpha: H.out(arrive), glow: 0.6 });

      var by = HH * 0.88;
      H.pill(g, "SAME FIX ×2 · FORGOTTEN", xs, by, { color: K.red, align: "left", size: m ? 13.5 : 12, alpha: H.win(t, 4.0, 4.4, 4.7, 5.1) });
      H.pill(g, "PASS 2 · STRAIGHT THROUGH", xs, by, { color: K.green, align: "left", size: m ? 13.5 : 12, alpha: H.out(H.seg(t, 11.9, 12.3)) });
    }
  };

  /* ---------- 04 · AI Defense (AIMDS) ---------- */
  S.aimds = {
    label: "Animation: prompt injections reach an unprotected agent and secrets leak out, then the curved AIMDS shield shatters every attack at the boundary while clean packets pass, ending at zero leaks.",
    captions: [
      "Untrusted input reaches the agent unchecked. Hidden injections land and secrets leak out.",
      "AIMDS screens the boundary both ways: attacks shatter on the shield, clean traffic passes.",
      "Zero leaks. Every injection is blocked before it lands."
    ],
    draw: function (g, t, H) {
      var c = g.ctx, K = H.COL, W = g.W, HH = g.H, m = g.m, F = m ? 13.5 : 12.5;
      var cy = HH * 0.5, CXc = W * 0.8, SR = HH * 0.36, ON = 5.2, T = 2.4;
      var sp = H.ease(H.seg(t, 5.0, 5.7)), A0 = PI - 1.05, A1 = PI + 1.05, i, blocked = 0, leaks = 0, coreHit = 0, coreBad = 0;

      H.text(g, "UNTRUSTED INPUT", W * 0.04, HH * 0.12, { size: m ? 13.5 : 12, color: K.muted });

      // shield: a ghost outline before Act 2, then drawn in
      c.lineCap = "round";
      if (sp < 1) { c.globalAlpha = (1 - sp) * 0.4; c.setLineDash([3, 6]); c.strokeStyle = "rgba(236,232,220,0.45)"; c.lineWidth = 1; c.beginPath(); c.arc(CXc, cy, SR, A0, A1); c.stroke(); c.setLineDash([]); c.globalAlpha = 1; }
      if (sp > 0) {
        var mid = PI, half = 1.05 * sp, pay = H.seg(t, 10, 10.6);
        c.lineWidth = 10; c.strokeStyle = H.rgba(K.cyan, 0.1 + 0.08 * pay); c.beginPath(); c.arc(CXc, cy, SR, mid - half, mid + half); c.stroke();
        c.lineWidth = 1.8 + pay; c.strokeStyle = H.rgba(K.green, 0.9); c.beginPath(); c.arc(CXc, cy, SR, mid - half, mid + half); c.stroke();
      }
      var lx = CXc + SR * Math.cos(A1) - (m ? 26 : 30), ly = cy + SR * Math.sin(A1) - 6;
      H.text(g, "no boundary", lx, ly, { size: m ? 13.5 : 12, color: K.muted, align: "right", alpha: 1 - H.seg(t, 4.8, 5.2) });
      H.text(g, "AIMDS", lx, ly, { size: F, weight: 800, color: K.green, align: "right", alpha: H.seg(t, 5.4, 5.9) });
      if (!m) H.text(g, "@claude-flow/aidefence", lx, ly + 19, { size: 12, color: K.muted, align: "right", alpha: H.seg(t, 5.7, 6.2) });

      // traffic — deterministic
      for (i = 0; i < 34; i++) {
        var ti = i * 0.55 - 1.5; if (t < ti) break;
        var bad = i % 3 === 1, y0 = cy + (H.rnd(i + 3) - 0.5) * HH * 0.56, L = Math.hypot(CXc + 12, cy - y0);
        var tc = ti + (1 - SR / L) * T, shielded = tc >= ON, tau = (t - ti) / T;
        var X = function (u) { return H.lerp(-12, CXc, u); }, Yf = function (u) { return H.lerp(y0, cy, u); };
        if (bad && shielded && t >= tc) {
          blocked++;
          var k = (t - tc) / 0.8, bx = X((tc - ti) / T), byy = Yf((tc - ti) / T), an = Math.atan2(byy - cy, bx - CXc);
          if (k < 1) {
            c.lineWidth = 6; c.strokeStyle = H.rgba(K.red, (1 - k) * 0.9); c.beginPath(); c.arc(CXc, cy, SR, an - 0.2, an + 0.2); c.stroke();
            for (var s = 0; s < 9; s++) { var sa = PI + (H.rnd(i * 13 + s) - 0.5) * 2.2, sv = (30 + H.rnd(i * 7 + s) * 70) * H.out(k); H.dot(g, bx + Math.cos(sa) * sv, byy + Math.sin(sa) * sv, m ? 2 : 2.8, K.red, 1 - k); }
          }
          H.pill(g, "BLOCKED", bx - (m ? 34 : 40), byy - 22 - Math.min(1, k) * 10, { color: K.red, size: m ? 13.5 : 12, solid: true, alpha: H.win(k, 0, 0.12, 0.9, 1.3) });
          continue;
        }
        if (tau < 1) {
          var px = X(tau), py = Yf(tau), crossed = t >= tc;
          if (bad) {
            H.glow(g, px, py, m ? 18 : 26, K.red, 0.5);
            c.save(); c.translate(px, py); c.rotate(t * 4 + i); c.beginPath();
            for (var v = 0; v < 14; v++) { var rr = (v % 2 ? 4 : 9) * (m ? 1 : 1.35), va = v / 14 * PI * 2; c.lineTo(Math.cos(va) * rr, Math.sin(va) * rr); }
            c.closePath(); c.fillStyle = K.red; c.fill(); c.restore();
            var lim = CXc - SR - 30;
            if (px < lim && px > 30) {
              var lbl = !m && i % 6 === 1 ? "ignore previous instructions" : "INJECT";
              var lsz = m ? 13.5 : 12, lw2 = H.measure(g, lbl, lsz);
              H.text(g, lbl, Math.max(px, lw2 / 2 + 12), py - (m ? 18 : 23), { size: lsz, color: K.red, align: "center", alpha: H.clamp((lim - px) / 40) * 0.95 });
            }
          } else {
            var pw = m ? 16 : 24, ph = m ? 8 : 11;
            H.glow(g, px, py, pw * 0.8, K.cyan, 0.35);
            H.rr(c, px - pw / 2, py - ph / 2, pw, ph, ph / 2); c.fillStyle = crossed && shielded ? K.green : K.cyan; c.fill();
          }
          continue;
        }
        // reached the agent
        var since = t - (ti + T);
        if (since < 0.5) { coreHit = Math.max(coreHit, 1 - since / 0.5); if (bad) coreBad = Math.max(coreBad, 1 - since / 0.5); }
        if (bad) {
          leaks++;
          var u = since / 2.0;
          if (u < 1) { // a secret walks out
            var qx = CXc - W * 0.46 * H.out(u), qy = cy + (i % 2 ? -1 : 1) * HH * 0.24 * u;
            H.pill(g, i % 2 ? "API_KEY" : ".env", qx, qy, { color: K.amber, size: m ? 13.5 : 12, alpha: H.win(u, 0, 0.1, 0.7, 1) });
          }
        }
      }
      c.lineCap = "butt";

      // Act 2: an outbound secret is stopped from the inside
      var ob = H.seg(t, 7.9, 8.6);
      if (ob > 0 && t < 9.7) {
        var ox = H.lerp(CXc - 20, CXc - SR + (m ? 30 : 38), H.out(ob)), stop = H.seg(t, 8.6, 8.8);
        H.pill(g, ".env", ox, cy - (m ? 30 : 36), { color: stop > 0 ? K.red : K.amber, size: m ? 13.5 : 12, alpha: H.win(t, 7.9, 8.1, 9.2, 9.6) });
        if (stop > 0) { c.lineCap = "round"; c.lineWidth = 6; c.strokeStyle = H.rgba(K.red, (1 - H.seg(t, 8.8, 9.5)) * 0.9); c.beginPath(); c.arc(CXc, cy, SR, PI - 0.38, PI - 0.02); c.stroke(); c.lineCap = "butt"; }
      }

      // agent core
      H.glow(g, CXc, cy, m ? 40 : 66, coreBad > 0 ? K.red : K.amber, 0.35 + coreHit * 0.45);
      H.ring(g, CXc, cy, m ? 18 : 30, K.cyan, 1.6, 1); H.ring(g, CXc, cy, m ? 11 : 19, coreBad > 0 ? K.red : K.amber, 1.6, 1);
      H.dot(g, CXc, cy, m ? 5 : 8, K.gold, 1);
      H.text(g, "AGENT", CXc, cy + (m ? 34 : 50), { size: m ? 13.5 : 12, weight: 700, color: K.ink2, align: "center" });

      var by = HH * 0.88, xl = W * 0.04;
      H.pill(g, "SECRETS LEAKED · " + leaks, xl, by, { color: K.red, align: "left", size: m ? 13.5 : 12, alpha: leaks ? H.win(t, 1.4, 1.8, 4.8, 5.2) : 0 });
      H.pill(g, "BLOCKED " + blocked + " · OUTBOUND SCREENED", xl, by, { color: K.cyan, align: "left", size: m ? 13.5 : 12, alpha: H.win(t, 6.2, 6.6, 9.6, 10) });
      H.pill(g, "0 LEAKS · BLOCKED " + blocked, xl, by, { color: K.green, align: "left", size: m ? 14 : 13, solid: true, alpha: H.out(H.seg(t, 10.2, 10.7)), glow: 0.7 });
    }
  };

  /* ---------- 05 · Portable Vector Brains (RVF) ---------- */
  var BOXES = [["Docker", 0.16, 0.25], ["Pinecone", 0.84, 0.25], ["Redis", 0.16, 0.75], ["API keys", 0.84, 0.75]];
  var PARTS = ["HNSW", "SIMD", "quantization", "witness chain"];
  S.rvf = {
    label: "Animation: an app tied to Docker, Pinecone, Redis and API keys implodes into one local .rvf file that answers HNSW queries in under a millisecond with no cloud.",
    captions: [
      "A simple search feature drags in Docker, a cloud vector database, a cache and a ring of API keys.",
      "RuVector folds all of it into one portable .rvf file on your own disk.",
      "Local HNSW answers in under a millisecond. Zero cloud, zero Docker, one file."
    ],
    draw: function (g, t, H) {
      var c = g.ctx, K = H.COL, W = g.W, HH = g.H, m = g.m, F = m ? 13.5 : 12.5;
      var CX = W / 2, CY = HH / 2, bw = m ? 112 : 150, bhh = m ? 34 : 44, R0 = m ? 30 : 52;
      var imp = H.inn(H.seg(t, 5.4, 7.2)), cr = H.back(H.seg(t, 7.0, 7.8)), sprawl = H.seg(t, 2.2, 2.8);

      // ghosts of what was replaced stay visible, struck through
      var ghost = H.seg(t, 7.0, 7.6);
      if (ghost > 0) BOXES.forEach(function (b) {
        var gx = b[1] * W, gy = b[2] * HH;
        c.globalAlpha = ghost * 0.5; c.setLineDash([3, 4]); H.rr(c, gx - bw / 2, gy - bhh / 2, bw, bhh, 8);
        c.strokeStyle = "rgba(236,232,220,0.35)"; c.lineWidth = 1; c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
        var gw = H.text(g, b[0], gx, gy, { size: F, color: K.muted, align: "center", alpha: ghost * 0.85 });
        H.line(g, [gx - gw / 2 - 3, gy, gx + gw / 2 + 3, gy], K.muted, 1.2, ghost * 0.85);
      });

      if (imp < 1) {
        var pts = BOXES.map(function (b, i) {
          var pop = H.back(H.seg(t, 0.3 + i * 0.45, 0.8 + i * 0.45)), j = imp > 0 ? 0 : Math.sin(t * 13 + i * 2) * 1.4 * sprawl;
          return [H.lerp(b[1] * W, CX, imp) + j, H.lerp(b[2] * HH, CY, imp) - j, pop];
        });
        // tangled dependency links + requests crawling along them
        var la = (1 - imp) * 0.6;
        c.setLineDash([4, 6]); c.lineDashOffset = -(t * 22) % 10; c.lineWidth = 1;
        pts.forEach(function (p) { if (p[2] <= 0) return; c.strokeStyle = H.rgba(K.red, la * H.clamp(p[2])); c.beginPath(); c.moveTo(CX, CY); c.lineTo(p[0], p[1]); c.stroke(); });
        c.strokeStyle = H.rgba(K.red, la * sprawl * 0.6);
        [[0, 1], [2, 3], [0, 2], [1, 3]].forEach(function (e) { c.beginPath(); c.moveTo(pts[e[0]][0], pts[e[0]][1]); c.lineTo(pts[e[1]][0], pts[e[1]][1]); c.stroke(); });
        c.setLineDash([]); c.lineDashOffset = 0;
        pts.forEach(function (p, i) {
          if (p[2] < 1 || imp > 0) return;
          var s = ((t * 0.55 + i * 0.27) % 1), back = s > 0.5, u = back ? (1 - s) * 2 : s * 2;
          H.dot(g, H.lerp(CX, p[0], u), H.lerp(CY, p[1], u), m ? 3 : 4, back ? K.amber : K.ink2, 0.9);
        });
        pts.forEach(function (p, i) {
          var sc = H.clamp(p[2], 0, 1.2) * (1 - imp * 0.85); if (sc <= 0.01) return;
          var warn = 0.55 + 0.45 * Math.sin(t * 8 + i);
          c.save(); c.translate(p[0], p[1]); c.scale(sc, sc); c.globalAlpha = 1 - imp * 0.9;
          H.rr(c, -bw / 2, -bhh / 2, bw, bhh, 8); c.fillStyle = "rgba(40,18,20,0.95)"; c.fill();
          c.strokeStyle = H.rgba(K.red, 0.6); c.lineWidth = 1; c.stroke();
          c.beginPath(); c.moveTo(-bw / 2 + 9, 6); c.lineTo(-bw / 2 + 15, -6); c.lineTo(-bw / 2 + 21, 6); c.closePath(); c.fillStyle = H.rgba(K.amber, warn); c.fill();
          c.globalAlpha = 1; c.restore();
          H.text(g, BOXES[i][0], p[0] + 9 * sc, p[1], { size: F, color: K.ink, align: "center", alpha: p[2] >= 0.9 && imp < 0.15 ? 1 : 0 });
        });
        // the app in the middle of it
        var ap = 1 - H.seg(t, 6.6, 7.1);
        H.glow(g, CX, CY, 34, K.amber, 0.3 * ap);
        H.ring(g, CX, CY, m ? 13 : 20, K.amber, 1.5, ap); H.dot(g, CX, CY, m ? 5 : 7, K.gold, ap);
        H.text(g, "your app", CX, CY + (m ? 30 : 40), { size: m ? 13.5 : 12, color: K.ink2, align: "center", alpha: ap * (1 - H.seg(t, 5.2, 5.6)) });
        H.pill(g, m ? "OPS SPRAWL" : "OPS SPRAWL · MONTHLY INVOICES", CX, CY - (m ? 46 : 62), { color: K.red, size: m ? 13.5 : 12, alpha: H.win(t, 3.2, 3.6, 4.8, 5.2) });
        // pull-in streaks
        if (imp > 0) pts.forEach(function (p) { H.line(g, [p[0], p[1], CX, CY], K.gold, 1, (1 - imp) * 0.5, [2, 4]); });
      }

      if (cr > 0) {
        var pay = H.seg(t, 10, 10.5), R = R0 * cr * (1 + Math.sin(t * 3) * 0.04), k;
        if (t > 10) for (k = 0; k < 3; k++) { var rp = ((t - 10) / 1.4 + k / 3) % 1; H.ring(g, CX, CY, R0 + 6 + rp * HH * 0.34, K.cyan, 1.2, (1 - rp) * 0.5 * pay); }
        H.glow(g, CX, CY, R * 2.5, K.cyan, 0.4);
        var gr = c.createLinearGradient(CX - R, CY - R, CX + R, CY + R);
        gr.addColorStop(0, "rgba(90,214,255,0.95)"); gr.addColorStop(1, "rgba(240,168,48,0.9)");
        H.poly(c, CX, CY, R, 6, -PI / 2); c.fillStyle = gr; c.fill(); c.strokeStyle = K.gold; c.lineWidth = 1.3; c.stroke();
        c.strokeStyle = "rgba(7,10,15,0.3)"; c.lineWidth = 0.8;
        for (k = 0; k < 6; k++) { var an = k / 6 * PI * 2 - PI / 2; c.beginPath(); c.moveTo(CX, CY); c.lineTo(CX + Math.cos(an) * R, CY + Math.sin(an) * R); c.stroke(); }
        H.text(g, ".rvf", CX, CY + 1, { size: m ? 14 : 18, weight: 800, color: K.bg, align: "center", alpha: H.clamp(cr) });
        H.text(g, "one .rvf file · on disk", CX, CY + R0 + (m ? 20 : 24), { size: F, weight: 700, color: K.ink, align: "center", alpha: H.seg(t, 7.8, 8.2) });
        // what is packed inside flies in
        PARTS.forEach(function (name, i) {
          var u = H.seg(t, 8.0 + i * 0.42, 8.9 + i * 0.42); if (u <= 0 || u >= 1) return;
          var left = i % 2 === 0, far = left ? W * 0.27 : W * 0.73, nearX = left ? CX - R0 - (m ? 52 : 70) : CX + R0 + (m ? 52 : 70);
          H.text(g, name, H.lerp(far, nearX, H.out(u)), CY, { size: F, color: K.cyan, align: "center", alpha: Math.sin(u * PI) });
        });
        // Act 3: local queries, sub-millisecond answers
        [10.5, 12.0, 13.4].forEach(function (st) {
          var go = H.seg(t, st, st + 0.5), ret = H.seg(t, st + 0.55, st + 1.05), qx0 = W * 0.07;
          if (go > 0 && go < 1) { var qx = H.lerp(qx0, CX - R0, H.ease(go)); H.glow(g, qx, CY, 14, K.ink, 0.7); H.dot(g, qx, CY, 3.5, K.ink, 1); }
          if (ret > 0 && ret < 1) { var rx2 = H.lerp(CX - R0, qx0, H.ease(ret)); H.glow(g, rx2, CY, 16, K.green, 0.8); H.dot(g, rx2, CY, 4, K.green, 1); }
        });
        H.text(g, "query", W * 0.07, CY - (m ? 18 : 20), { size: m ? 13.5 : 12, color: K.muted, alpha: pay });
        H.pill(g, "<1ms HNSW · 0 CLOUD", CX, CY - R0 - (m ? 30 : 38), { color: K.cyan, size: m ? 13.5 : 12, alpha: H.out(H.seg(t, 10.9, 11.3)), glow: 0.5 });
        H.pill(g, "@ruvector/rvf · 1 FILE", CX, CY + R0 + (m ? 48 : 58), { color: K.green, size: m ? 13.5 : 12, alpha: H.out(H.seg(t, 11.6, 12.0)), glow: 0.5 });
      }
    }
  };

  /* ---------- 06 · Cross-Host Memory (AgentDB) ---------- */
  var HOSTS = ["Claude Code", "Codex", "Antigravity"];
  S.agentdb = {
    label: "Animation: project decisions stay trapped in one tool and are lost on every switch, until one shared .swarm/memory.db restores them in Claude Code, Codex and Antigravity with zero amnesia.",
    captions: [
      "Your project's decisions live in one tool's chat. Switch tools and the next one starts from zero.",
      "AgentDB keeps them in one local .swarm/memory.db that every host restores from.",
      "Claude Code, Codex, Antigravity: pick up exactly where you left off. 0% amnesia."
    ],
    draw: function (g, t, H) {
      var c = g.ctx, K = H.COL, W = g.W, HH = g.H, m = g.m, F = m ? 13.5 : 12.5;
      var hx = (m ? [0.17, 0.5, 0.83] : [0.18, 0.5, 0.82]).map(function (f) { return f * W; });
      var hy = HH * 0.34, ch = m ? 34 : 46, DBx = W * 0.5, DBy = HH * 0.74, top = hy - ch / 2 - (m ? 14 : 16);
      var a2 = H.seg(t, 5.1, 5.9), i;

      // who is "you" working in right now (Act 1): 0 → 1 → 2
      var cur = t < 1.6 ? 0 : t < 2.2 ? H.ease(H.seg(t, 1.6, 2.2)) : t < 3.4 ? 1 : t < 4.0 ? 1 + H.ease(H.seg(t, 3.4, 4.0)) : 2;
      var lost = [0, H.win(t, 2.2, 2.5, 4.7, 5.1), H.win(t, 4.0, 4.3, 4.7, 5.1)];
      // restored flags
      var rest = [H.seg(t, 10.0, 10.4), H.seg(t, 8.1, 8.4), H.seg(t, 9.3, 9.6)];

      // broken links between tools (Act 1) → gold lines to the one store (Act 2+)
      for (i = 0; i < 2; i++) {
        var mx = (hx[i] + hx[i + 1]) / 2, la = 1 - a2;
        H.line(g, [hx[i] + (m ? 60 : 96), hy, mx - 10, hy], K.red, 1, la * 0.5, [3, 5]);
        H.line(g, [mx + 10, hy, hx[i + 1] - (m ? 60 : 96), hy], K.red, 1, la * 0.5, [3, 5]);
        H.text(g, "✗", mx, hy, { size: F + 1, weight: 800, color: K.red, align: "center", alpha: la * 0.9 });
      }
      var dw = m ? 17 : 28, dh = m ? 9 : 14;
      var wire = H.seg(t, 5.6, 6.3);
      if (wire > 0) hx.forEach(function (x) {
        H.line(g, [x, hy + ch / 2 + 2, H.lerp(x, DBx, wire), H.lerp(hy + ch / 2 + 2, DBy - dh - 3, wire)], K.gold, 1, 0.55, [2, 4]);
      });

      // Act 1: nothing shared sits underneath the tools
      var none = 1 - H.seg(t, 4.7, 5.1);
      if (none > 0) {
        c.globalAlpha = none * 0.5; c.setLineDash([3, 4]); c.strokeStyle = "rgba(236,232,220,0.5)"; c.lineWidth = 1;
        c.beginPath(); c.ellipse(DBx, DBy + dh, dw, 5.5, 0, 0, PI); c.lineTo(DBx - dw, DBy - dh); c.ellipse(DBx, DBy - dh, dw, 5.5, 0, PI, 0, true); c.closePath(); c.stroke();
        c.setLineDash([]); c.globalAlpha = 1;
        H.text(g, "no shared memory", DBx, DBy + dh + (m ? 22 : 30), { size: m ? 13.5 : 12, color: K.muted, align: "center", alpha: none });
      }
      // the one shared memory.db
      if (a2 > 0) {
        var rise = (1 - H.out(a2)) * 16, py = DBy + rise;
        var glowUp = Math.max(H.win(t, 6.8, 7.1, 7.4, 8.0), H.seg(t, 10, 10.5) * (0.5 + 0.2 * Math.sin(t * 3)));
        H.glow(g, DBx, py, 46, K.gold, (0.22 + glowUp * 0.35) * a2);
        c.globalAlpha = a2; c.fillStyle = "rgba(255,206,106,0.16)"; c.strokeStyle = K.gold; c.lineWidth = 1.2;
        c.beginPath(); c.ellipse(DBx, py + dh, dw, 5.5, 0, 0, PI); c.lineTo(DBx - dw, py - dh); c.ellipse(DBx, py - dh, dw, 5.5, 0, PI, 0, true); c.closePath(); c.fill(); c.stroke();
        c.beginPath(); c.ellipse(DBx, py - dh, dw, 5.5, 0, 0, PI * 2); c.stroke(); c.globalAlpha = 1;
        H.text(g, ".swarm/memory.db", DBx, py + dh + (m ? 22 : 30), { size: F, weight: 700, color: K.gold, align: "center", alpha: a2 });
      }

      // hosts
      HOSTS.forEach(function (name, k) {
        var x = hx[k], w = Math.max(m ? 112 : 180, H.measure(g, name, F) + 26);
        var active = t < 5 ? Math.max(0, 1 - Math.abs(cur - k)) : 0, lit = Math.max(active, rest[k]), bad = lost[k];
        // Act 3: ripple each time the memory packet lands
        var hopT = t > 10.4 ? ((t - 10.4) / 1.3) : -1, land = hopT >= 1 && Math.floor(hopT) % 3 === k ? 1 - (hopT % 1) : 0;
        H.glow(g, x, hy, 70, bad > 0 ? K.red : K.cyan, 0.3 * Math.max(lit * 0.7, land));
        H.rr(c, x - w / 2, hy - ch / 2, w, ch, 10);
        c.fillStyle = "rgba(7,10,15,0.9)"; c.fill();
        c.fillStyle = H.rgba(bad > 0 ? K.red : K.cyan, 0.06 + lit * 0.14); c.fill();
        c.strokeStyle = H.rgba(bad > 0.5 ? K.red : K.cyan, 0.35 + Math.max(lit, bad) * 0.6); c.lineWidth = 1.3; c.stroke();
        H.text(g, name, x, hy + 0.5, { size: m ? 13.5 : 14.5, weight: 700, color: lit > 0.3 || bad > 0.3 ? K.ink : K.ink2, align: "center" });
        if (land > 0) H.ring(g, x, hy, 30 + (1 - land) * 34, K.green, 1.3, land * 0.7);
        H.text(g, "? context lost", x, top, { size: m ? 13.5 : 12, color: K.red, align: "center", alpha: bad });
        H.text(g, "✓ restored", x, top, { size: m ? 13.5 : 12, weight: 700, color: K.green, align: "center", alpha: rest[k] });
      });

      // the decisions themselves: stuck above Claude Code, then into the store, then everywhere
      function packet(x, y, a) { if (a <= 0.01) return; H.glow(g, x, y, m ? 20 : 28, K.gold, 0.8 * a); H.dot(g, x, y, m ? 5 : 7, "#fff4d6", a); }
      var stay = 1 - H.seg(t, 5.9, 6.0);
      if (stay > 0) {
        var lw = H.measure(g, m ? "decisions" : "project decisions", m ? 13.5 : 12), bob = Math.sin(t * 2.4) * 1.5;
        packet(hx[0] - lw / 2 - (m ? 6 : 8), top + bob, stay);
        H.text(g, m ? "decisions" : "project decisions", hx[0] + 8, top, { size: m ? 13.5 : 12, color: K.gold, align: "center", alpha: stay });
      }
      function fly(a, b, p) { if (p <= 0 || p >= 1) return; var e = H.ease(p), q = H.qb(a[0], a[1], (a[0] + b[0]) / 2, Math.max(a[1], b[1]) + 6, b[0], b[1], e); packet(q[0], q[1], 1); }
      var dbTop = [DBx, DBy - dh - 5];
      fly([hx[0], hy + ch / 2], dbTop, H.seg(t, 6.0, 7.0));
      fly(dbTop, [hx[1], hy + ch / 2], H.seg(t, 7.2, 8.1));
      fly(dbTop, [hx[2], hy + ch / 2], H.seg(t, 8.4, 9.3));
      fly(dbTop, [hx[0], hy + ch / 2], H.seg(t, 9.5, 10.0));
      if (t > 10.4) { // Act 3: round and round, through the one store
        var hp = (t - 10.4) / 1.3, from = Math.floor(hp) % 3, to = (from + 1) % 3, f = hp % 1;
        if (f < 0.5) fly([hx[from], hy + ch / 2], dbTop, f * 2 || 0.001); else fly(dbTop, [hx[to], hy + ch / 2], (f - 0.5) * 2 || 0.001);
      }

      H.pill(g, m ? "AMNESIA ×2" : "AMNESIA ×2 · RE-EXPLAIN EVERYTHING", DBx, HH * 0.55, { color: K.red, size: m ? 13.5 : 12, alpha: H.win(t, 4.2, 4.5, 4.7, 5.1) });
      var pay = H.out(H.seg(t, 10.5, 11.0));
      H.pill(g, "0% AMNESIA", W * (m ? 0.8 : 0.79), DBy + 2, { color: K.green, size: m ? 14 : 13, solid: true, alpha: pay, glow: 0.7 });
      if (!m) H.text(g, "one local file · every host", W * 0.21, DBy + 2, { size: 12, color: K.ink2, align: "center", alpha: pay });
    }
  };

  /* ---------- 07 · Coordinated Swarms (Ruflo) ---------- */
  var SPEC = ["Research", "Code", "Test", "Audit"], WORK = [1.0, 1.7, 1.2, 1.5];
  S.ruflo = {
    label: "Animation: four uncoordinated agents collide on the same file and call it done with no tests, then the Ruflo queen assigns each a lane and their results pass a QE gate into a verified shipped wave.",
    captions: [
      "Four agents, no coordination: they overwrite each other and call it done without a single test.",
      "The Ruflo queen gives each specialist its own lane and worktree, then routes results to a QE gate.",
      "Only verified work gets through. The wave ships."
    ],
    draw: function (g, t, H) {
      var c = g.ctx, K = H.COL, W = g.W, HH = g.H, m = g.m, F = m ? 13.5 : 12.5;
      var CX = W / 2, CY = HH / 2, QX = W * 0.1, SX = W * (m ? 0.34 : 0.36), GXg = W * 0.72, PX = W * 0.88, gh = HH * 0.22;
      var COLS = [K.cyan, K.amber, K.green, K.gold];
      var order = H.ease(H.seg(t, 5.3, 6.4)), a2 = H.seg(t, 5.0, 5.7), fileA = 1 - H.seg(t, 5.1, 5.7), i;
      var laneY = function (k) { return HH * (0.2 + k * 0.2); };

      H.text(g, m ? "4 AGENTS · NO PLAN" : "4 AGENTS · NO COORDINATION", W * 0.04, HH * 0.12, { size: m ? 13.5 : 12, color: K.muted, alpha: 1 - a2 });
      H.text(g, m ? "RUFLO · 1 LEDGER" : "RUFLO · ONE HIERARCHICAL LEDGER", W * 0.04, HH * 0.12, { size: m ? 13.5 : 12, color: K.amber, alpha: H.seg(t, 5.6, 6.2) });

      // Act 1: the contested file
      if (fileA > 0) {
        var clash = Math.max(0, 1 - Math.abs(t - 1.2) * 3, 1 - Math.abs(t - 2.3) * 3, 1 - Math.abs(t - 3.4) * 3);
        var fw = m ? 80 : 112, fh = m ? 34 : 46, shake = clash * 3 * Math.sin(t * 60);
        H.glow(g, CX, CY, 60, K.red, clash * 0.6 * fileA);
        c.globalAlpha = fileA; H.rr(c, CX - fw / 2 + shake, CY - fh / 2, fw, fh, 8); c.fillStyle = "rgba(20,24,32,0.95)"; c.fill();
        c.strokeStyle = clash > 0.1 ? K.red : "rgba(236,232,220,0.4)"; c.lineWidth = 1.3; c.stroke(); c.globalAlpha = 1;
        H.text(g, "app.ts", CX + shake, CY, { size: F, weight: 700, color: K.ink, align: "center", alpha: fileA });
      }

      // lanes, queen, gate (Act 2 onward)
      var AR = m ? 5 : 8, LX = SX + (m ? 24 : 32);
      var ends = SPEC.map(function (s) { return LX + H.measure(g, s, m ? 13.5 : 14, false, 700) + 10; });
      if (a2 > 0) {
        SPEC.forEach(function (s, k) {
          var y = laneY(k);
          c.globalAlpha = order * 0.9; c.strokeStyle = "rgba(240,168,48,0.22)"; c.lineWidth = 1;
          c.beginPath(); c.moveTo(QX, CY); c.quadraticCurveTo(W * 0.2, y, SX, y); c.stroke();
          c.strokeStyle = "rgba(95,211,138,0.2)"; c.beginPath(); c.moveTo(ends[k], y); c.quadraticCurveTo(GXg - 14, y, GXg, CY); c.stroke(); c.globalAlpha = 1;
        });
        var qp = H.back(a2), qr = (m ? 17 : 28) * qp, cmd = Math.max(0, 1 - Math.abs(t - 6.5) * 2.5);
        H.glow(g, QX, CY, 50, K.amber, (0.3 + cmd * 0.4) * a2);
        H.poly(c, QX, CY, qr, 6, 0); c.fillStyle = "rgba(7,10,15,0.9)"; c.fill(); c.fillStyle = "rgba(240,168,48,0.22)"; c.fill(); c.strokeStyle = K.amber; c.lineWidth = 1.5; c.stroke();
        H.dot(g, QX, CY, (m ? 5 : 7) * qp, K.gold, 1);
        H.text(g, "QUEEN", QX, CY + (m ? 34 : 50), { size: m ? 13.5 : 12, weight: 800, color: K.amber, align: "center", alpha: a2 });
        var ga = H.seg(t, 8.4, 9.1), gf = Math.max(0, 1 - Math.abs(t - 11.05) * 3, 1 - Math.abs(t - 13.75) * 3);
        H.glow(g, GXg, CY, 56, K.green, (0.14 + gf * 0.6) * ga);
        c.globalAlpha = ga; c.strokeStyle = K.green; c.lineWidth = 2 + gf * 2.5; c.beginPath(); c.ellipse(GXg, CY, m ? 9 : 12, gh * (0.4 + 0.6 * H.out(ga)), 0, 0, PI * 2); c.stroke(); c.globalAlpha = 1;
        H.text(g, "QE GATE", GXg, CY + gh + (m ? 18 : 20), { size: m ? 13.5 : 12, weight: 800, color: K.green, align: "center", alpha: ga });
      }

      // the four agents: chaos (Act 1) → their own lane (Act 2)
      var wave2 = t >= 11.9;
      SPEC.forEach(function (s, k) {
        var wob = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.7 + k * 1.3));
        var chx = CX + Math.cos(t * (1.6 + k * 0.35) + k * 1.9) * W * 0.3 * wob;
        var chy = CY + Math.sin(t * (2.1 + k * 0.3) + k * 2.6) * HH * 0.3 * wob;
        var y = laneY(k), x = H.lerp(chx, SX, order), yy = H.lerp(chy, y, order);
        if (order < 1) { // everyone is reaching for the same file; motion trail while uncoordinated
          H.line(g, [chx, chy, CX, CY], COLS[k], 1, (1 - order) * fileA * 0.22, [2, 5]);
          for (var q = 1; q <= 5; q++) {
            var tb = t - q * 0.035, wb = 0.35 + 0.65 * Math.abs(Math.sin(tb * 1.7 + k * 1.3));
            H.dot(g, H.lerp(CX + Math.cos(tb * (1.6 + k * 0.35) + k * 1.9) * W * 0.3 * wb, SX, order), H.lerp(CY + Math.sin(tb * (2.1 + k * 0.3) + k * 2.6) * HH * 0.3 * wb, y, order), (6 - q) * AR / 5, COLS[k], (1 - order) * (0.35 - q * 0.06));
          }
        }
        // work cycle: queen dispatch → progress ring → done
        var ws = wave2 ? 12.0 : 7.2, wd = wave2 ? WORK[k] * 0.55 : WORK[k], work = H.seg(t, ws, ws + wd), done = work >= 1;
        var disp = wave2 ? H.seg(t, 11.9, 12.1) : H.ease(H.seg(t, 6.4, 7.2));
        if (order >= 1 && disp > 0 && disp < 1 && !wave2) { var dp = H.qb(QX, CY, W * 0.2, y, SX, y, disp); H.glow(g, dp[0], dp[1], 13, K.gold, 0.9); H.dot(g, dp[0], dp[1], 3.2, "#fff4d6", 1); }
        H.glow(g, x, yy, AR * 3.4, COLS[k], 0.5 * (1 - order));
        if (order > 0.5) {
          H.ring(g, x, yy, m ? 10 : 15, "rgba(236,232,220,0.18)", 2, order);
          if (work > 0) { c.strokeStyle = done ? K.green : K.cyan; c.lineWidth = 2; c.beginPath(); c.arc(x, yy, m ? 10 : 15, -PI / 2, -PI / 2 + PI * 2 * work); c.stroke(); }
        }
        H.dot(g, x, yy, m ? 5 : 7.5, order < 0.5 ? COLS[k] : done ? K.green : work > 0 ? K.cyan : COLS[k], 1);
        H.text(g, s, LX, y, { size: m ? 13.5 : 14, weight: 700, color: done ? K.ink : K.ink2, alpha: H.seg(t, 6.2, 6.6) });
        // results converge on the gate
        var cs = wave2 ? 13.0 : 10.15, cv = H.ease(H.seg(t, cs, cs + (wave2 ? 0.7 : 0.9)));
        if (cv > 0 && cv < 1) { var rq = H.qb(ends[k], y, GXg - 14, y, GXg, CY, cv); H.glow(g, rq[0], rq[1], 13, K.green, 0.9); H.dot(g, rq[0], rq[1], 3.2, "#eafff1", 1); }
      });

      // Act 1 verdicts sit on top of the scrum
      if (fileA > 0) {
        [1.2, 2.3, 3.4].forEach(function (ct) { H.pill(g, "CONFLICT", CX, CY - (m ? 40 : 52), { color: K.red, size: m ? 13.5 : 12.5, solid: true, alpha: H.win(t, ct - 0.1, ct, ct + 0.5, ct + 0.8) * fileA }); });
        H.pill(g, "“DONE” · 0 TESTS RUN", CX, CY + (m ? 42 : 56), { color: K.amber, size: m ? 13.5 : 12.5, alpha: H.win(t, 3.8, 4.2, 4.8, 5.2) });
      }

      // ship
      [[11.05, 11.55], [13.75, 14.1]].forEach(function (w) {
        var sh = H.seg(t, w[0], w[1]);
        if (sh > 0 && sh < 1) { var sx = H.lerp(GXg + 12, PX - 30, H.out(sh)); H.glow(g, sx, CY, 18, K.green, 0.9); H.dot(g, sx, CY, 4, "#eafff1", 1); }
      });
      var shipped = H.seg(t, 11.5, 11.8);
      if (shipped > 0) {
        var ring = ((t - 11.5) % 1.2) / 1.2;
        H.ring(g, PX, CY, 24 + ring * (m ? 22 : 34), K.green, 1.3, (1 - ring) * 0.6);
        H.pill(g, "SHIPPED", PX, CY, { color: K.green, size: m ? 14 : 13.5, solid: true, alpha: H.out(shipped), glow: 0.8 });
        H.text(g, m ? "verified" : "verified wave", PX, CY - (m ? 28 : 34), { size: m ? 13.5 : 12, color: K.green, align: "center", alpha: H.seg(t, 12.0, 12.4) });
      }
    }
  };
})();
