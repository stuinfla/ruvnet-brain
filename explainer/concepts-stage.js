/* ============================================================================
   RuvNet Brain — "Without vs With" Three.js stage (#brain-stage)
   One WebGL context. One particle per live repo (213+ live repos; N = 213) morphs from a
   tumbling drift cloud (agent rays bounce off stale-README ghosts) into an ordered
   geodesic constellation around a crystalline Brain core (one golden/emerald
   beam locks the verified source in <300ms). DOM overlays inside .sc-stage-view carry the
   story at a glance: failure telemetry (QUOTA 11% · ×38 RETRIES · PHANTOM API) while
   "Without", and a source-path pill pinned to the projected lock point while "With".
   This is an interactive demo PLAYER, not page decoration: it plays live by default —
   also under prefers-reduced-motion — and carries an explicit Pause / Play button
   ([data-stage-play]). Reduced motion only removes the camera tremor. The loop stops
   while paused, off-screen or in a hidden tab; CSS fallback when WebGL is unavailable.
   Listens for "sc:contrast-view" (dispatched by main.js) to sync with Part 1.
   ============================================================================ */
(function () {
  "use strict";
  var root = document.getElementById("brain-stage");
  if (!root) return;

  var view = root.querySelector(".sc-stage-view");
  var canvas = root.querySelector(".sc-stage-canvas");
  var modeBtns = Array.prototype.slice.call(root.querySelectorAll("[data-stage-mode]"));
  var autoBtn = root.querySelector("[data-stage-auto]");
  var playBtn = root.querySelector("[data-stage-play]");
  var playLabel = playBtn && playBtn.querySelector("[data-stage-play-label]");
  var hud = {};
  ["label", "mode", "latency", "quota", "bar", "target", "chips", "lock"].forEach(function (k) { hud[k] = root.querySelector("[data-hud='" + k + "']"); });
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // 213+ live repos → one particle each
  var N = 213;
  var FAIL = { quota: 11, retries: 38 }; // the "Without" telemetry — same numbers as the overlay in index.html
  var COPY = {
    without: { label: "Without RuvNet Brain · drift & guesswork", mode: "Guessing", chips: ["DRIFT", "STALE README", "GUESSING"],
      targets: ["phantom: RvfClient.connect()", "stale: diskann-backend.ts", "drift: README v0.3", "guess: pinecone.upsert()"] },
    with: { label: "With RuvNet Brain · the on-ramp", mode: "Grounded", chips: ["<300ms LOCK", "VERIFIED SOURCE", "QUOTA SAVED"],
      targets: ["crates/rvf/rvf-runtime/src/store.rs ✓"] } // grounded: ruvector/crates/rvf/rvf-runtime/src/store.rs
  };

  var state = {
    mode: "without", auto: true, paused: false, hovered: false, cycled: false, started: false, locked: false,
    p: 0, quota: FAIL.quota, retries: FAIL.retries, modeAt: 0, lastHud: 0, targetIdx: 0
  };
  var fx = null, renderer = null;

  function now() { return (window.performance && performance.now ? performance.now() : Date.now()) / 1000; }
  function clamp01(x) { return Math.max(0, Math.min(1, x)); }
  function ease(x) { x = clamp01(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }

  /* ---------------- HUD + controls (work even without WebGL) ---------------- */
  function setChips(list, kind) {
    if (!hud.chips) return;
    hud.chips.innerHTML = "";
    list.forEach(function (txt) {
      var li = document.createElement("li");
      li.className = "sc-chip sc-chip--" + kind;
      li.textContent = txt;
      hud.chips.appendChild(li);
    });
  }
  function syncControls() {
    root.setAttribute("data-mode", state.mode);
    modeBtns.forEach(function (b) {
      var m = b.getAttribute("data-stage-mode");
      b.setAttribute("aria-pressed", (!state.auto && m === state.mode) ? "true" : "false");
      b.classList.toggle("is-current", m === state.mode);
    });
    if (autoBtn) autoBtn.setAttribute("aria-pressed", state.auto ? "true" : "false");
    if (playBtn) {
      // aria-pressed = "the demo is playing"; the visible label names the action a click performs
      playBtn.setAttribute("aria-pressed", state.paused ? "false" : "true");
      playBtn.setAttribute("data-playing", state.paused ? "false" : "true");
      playBtn.setAttribute("aria-label", state.paused ? "Play the 3D demo" : "Pause the 3D demo");
      if (playLabel) playLabel.textContent = state.paused ? "Play" : "Pause";
    }
    root.classList.toggle("is-paused", state.paused);
    var c = COPY[state.mode];
    if (hud.label && hud.label.textContent !== c.label) hud.label.textContent = c.label;
    setChips(c.chips, state.mode);
    if (state.mode !== "with") root.classList.remove("is-locked");
  }
  function setMode(mode, opts) {
    opts = opts || {};
    if (typeof opts.auto === "boolean") state.auto = opts.auto;
    if (mode !== state.mode) {
      state.mode = mode;
      state.modeAt = now();
      state.retries = mode === "with" ? 0 : FAIL.retries;
      state.targetIdx = 0;
      state.locked = false;
      if (fx) fx.onMode(mode);
    }
    syncControls();
    if (state.paused || !renderer) {
      // paused or static fallback: no morph can play, so snap straight to the settled frame for this mode
      state.p = mode === "with" ? 1 : 0;
      state.quota = mode === "with" ? 97 : FAIL.quota;
      state.retries = mode === "with" ? 0 : FAIL.retries;
      state.locked = mode === "with";
      if (fx) fx.still();
    }
    updateHud(true);
  }

  function updateHud(force) {
    var t = now();
    if (!force && t - state.lastHud < 0.1) return;
    state.lastHud = t;
    var w = state.mode === "with", e = ease(state.p);
    var morphing = !state.paused && Boolean(renderer) && (w ? (e < 0.96 || !state.locked) : e > 0.04);
    if (hud.mode) hud.mode.textContent = morphing ? "Morphing…" : COPY[state.mode].mode;
    if (hud.latency) {
      hud.latency.textContent = w
        ? (morphing ? "locking…" : (state.paused ? 240 : 190 + Math.round(Math.random() * 90)) + " ms")
        : (state.paused ? "6.4" : (2.2 + Math.random() * 6.6).toFixed(1)) + "s ×" + state.retries;
    }
    var q = Math.max(0, Math.min(100, state.quota));
    if (hud.quota) hud.quota.textContent = Math.round(q) + "%";
    if (hud.bar) hud.bar.style.transform = "scaleX(" + (q / 100).toFixed(3) + ")";
    if (hud.target) {
      var list = COPY[state.mode].targets;
      if (!w && !state.paused && Math.random() < 0.18) state.targetIdx = (state.targetIdx + 1) % list.length;
      hud.target.textContent = list[state.targetIdx % list.length];
    }
  }

  modeBtns.forEach(function (b) {
    b.addEventListener("click", function () {
      setMode(b.getAttribute("data-stage-mode"), { auto: false });
      if (fx) fx.pulse();
    });
  });
  if (autoBtn) autoBtn.addEventListener("click", function () {
    state.auto = !state.auto; state.modeAt = now(); syncControls();
  });
  if (playBtn) playBtn.addEventListener("click", function () {
    state.paused = !state.paused;
    state.modeAt = now(); // the auto story's hold restarts from the moment you press Play
    syncControls();
    if (fx) fx.refresh();
    updateHud(true);
  });
  // Part 1 segmented control / plates → stage (one direction only, no loop)
  document.addEventListener("sc:contrast-view", function (ev) {
    var v = ev.detail && ev.detail.view;
    if (v === "actual") setMode("without", { auto: false });
    else if (v === "expected") setMode("with", { auto: false });
    else if (v === "both") { state.auto = true; state.modeAt = now(); syncControls(); }
  });

  // Click / Enter on the stage switches mode — also in the static (no-WebGL) fallback
  view.addEventListener("click", function () {
    setMode(state.mode === "with" ? "without" : "with", { auto: false });
    if (fx) fx.pulse();
  });
  view.addEventListener("keydown", function (ev) {
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); view.click(); }
  });
  syncControls(); updateHud(true);

  /* WebGL is built lazily, when the stage nears the viewport — never at parse time
     (shader compiles must not block DOMContentLoaded or first paint). */
  if ("IntersectionObserver" in window) {
    var lazy = new IntersectionObserver(function (ents) {
      if (ents[0].isIntersecting) { lazy.disconnect(); initGL(); }
    }, { rootMargin: "400px 0px" });
    lazy.observe(root);
  } else initGL();

  /* ---------------- WebGL scene ---------------- */
  function initGL() {
    var T = window.THREE, isSoft = false;
    try {
      if (T && canvas) renderer = new T.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
    } catch (e) { renderer = null; }
    if (renderer) {
      var gl = renderer.getContext(), dbg = gl.getExtension("WEBGL_debug_renderer_info");
      isSoft = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
    }
    if (!renderer) {
      root.classList.add("is-static");
      state.auto = false;
      setMode(state.mode, { auto: false });
      return;
    }
    root.classList.add("is-live");
    renderer.setPixelRatio(isSoft ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);

    var C = { amber: new T.Color(0xf0a830), gold: new T.Color(0xffce6a), cyan: new T.Color(0x5ad6ff), green: new T.Color(0x5fd38a), red: new T.Color(0xff6b5e), white: new T.Color(0xfff6e0) };
    var scene = new T.Scene();
    var camera = new T.PerspectiveCamera(38, 16 / 9, 0.1, 100);
    var world = new T.Group(); scene.add(world);

    function glowTexture() {
      var c = document.createElement("canvas"); c.width = c.height = 64;
      var g = c.getContext("2d"), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.22, "rgba(255,255,255,.85)");
      r.addColorStop(0.5, "rgba(255,255,255,.22)"); r.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = r; g.fillRect(0, 0, 64, 64);
      return new T.CanvasTexture(c);
    }
    var GLOW = glowTexture();
    function additive(opts) {
      opts.transparent = true; opts.depthWrite = false; opts.blending = T.AdditiveBlending; return opts;
    }
    function sprite(color, scale, opacity) {
      var s = new T.Sprite(new T.SpriteMaterial(additive({ map: GLOW, color: color, opacity: opacity })));
      s.scale.setScalar(scale); return s;
    }

    /* Layout adapts to aspect so the scene frames well on 1440 desktop and 390 phones */
    var L = { agent: new T.Vector3(-7.2, -1.4, 1.5), spread: new T.Vector3(6.8, 4.2, 3.6), R: 4.1 };

    /* --- one particle per live repo (N): chaos seeds + Fibonacci-sphere order --- */
    var seeds = [], order = [], i, j;
    var golden = Math.PI * (3 - Math.sqrt(5));
    for (i = 0; i < N; i++) {
      var y = 1 - (i / (N - 1)) * 2, rad = Math.sqrt(1 - y * y), th = golden * i;
      order.push(new T.Vector3(Math.cos(th) * rad, y, Math.sin(th) * rad));
      seeds.push({
        base: new T.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1),
        ph: Math.random() * Math.PI * 2, sp: 0.35 + Math.random() * 0.6, delay: Math.random() * 0.35,
        warm: Math.random()
      });
    }
    var pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
    var pGeo = new T.BufferGeometry();
    pGeo.setAttribute("position", new T.BufferAttribute(pos, 3));
    pGeo.setAttribute("color", new T.BufferAttribute(col, 3));
    var pMat = new T.PointsMaterial(additive({ size: 0.42, map: GLOW, vertexColors: true, sizeAttenuation: true, opacity: 0.95 }));
    var cloud = new T.Group(); world.add(cloud);
    var points = new T.Points(pGeo, pMat); points.frustumCulled = false; cloud.add(points);

    // Constellation edges: each node to its 2 nearest sphere neighbours
    var edges = [];
    for (i = 0; i < N; i++) {
      var best = [[1e9, -1], [1e9, -1]];
      for (j = 0; j < N; j++) {
        if (j === i) continue;
        var d = order[i].distanceToSquared(order[j]);
        if (d < best[0][0]) { best[1] = best[0]; best[0] = [d, j]; } else if (d < best[1][0]) best[1] = [d, j];
      }
      if (i < best[0][1]) edges.push(i, best[0][1]);
      if (i < best[1][1]) edges.push(i, best[1][1]);
    }
    var ePos = new Float32Array(edges.length * 3);
    var eGeo = new T.BufferGeometry(); eGeo.setAttribute("position", new T.BufferAttribute(ePos, 3));
    var eMat = new T.LineBasicMaterial(additive({ color: C.cyan, opacity: 0 }));
    var edgeLines = new T.LineSegments(eGeo, eMat); edgeLines.frustumCulled = false; cloud.add(edgeLines);

    // Verified target = the node facing the camera, upper-right
    var aim = new T.Vector3(0.55, 0.3, 0.78).normalize(), tgt = 0, bestDot = -2;
    order.forEach(function (v, k) { var dd = v.dot(aim); if (dd > bestDot) { bestDot = dd; tgt = k; } });

    /* --- Agent node --- */
    var agent = new T.Group(); world.add(agent);
    var agentCore = new T.Mesh(new T.OctahedronGeometry(0.34, 0), new T.MeshBasicMaterial({ color: C.gold }));
    agent.add(agentCore, sprite(C.amber, 2.6, 0.9));

    /* --- Stale-README ghosts (red rings + amber tetrahedra) --- */
    var ghosts = [];
    for (i = 0; i < 6; i++) {
      var isRing = i % 2 === 0;
      var gGeo = isRing ? new T.TorusGeometry(0.62, 0.03, 8, 48) : new T.TetrahedronGeometry(0.62, 0);
      var gMat = new T.MeshBasicMaterial(additive({ color: isRing ? C.red : C.amber, wireframe: !isRing, opacity: 0.85 }));
      var gm = new T.Mesh(gGeo, gMat);
      var a = (i / 6) * Math.PI * 2 + 0.4;
      gm.userData = { home: new T.Vector3(Math.cos(a) * 0.62, Math.sin(a * 1.7) * 0.55, Math.sin(a) * 0.5), flash: 0, spin: 0.4 + Math.random() };
      world.add(gm); ghosts.push(gm);
    }

    /* --- Brain core: faceted icosahedron + wireframe shell + orbit rings --- */
    var brain = new T.Group(); world.add(brain);
    var shellMat = new T.MeshBasicMaterial(additive({ color: C.cyan, wireframe: true, opacity: 0.9 }));
    var innerMat = new T.MeshBasicMaterial(additive({ color: C.amber, opacity: 0.55 }));
    var shell = new T.Mesh(new T.IcosahedronGeometry(1.15, 1), shellMat);
    var inner = new T.Mesh(new T.IcosahedronGeometry(0.62, 0), innerMat);
    var halo = sprite(C.gold, 5.2, 0.7);
    var ringMats = [], rings = [];
    [[1.75, C.cyan, 0.9, 0.2], [2.2, C.amber, -0.5, 1.1], [2.6, C.green, 1.3, -0.6]].forEach(function (r) {
      var m = new T.MeshBasicMaterial(additive({ color: r[1], opacity: 0.7 }));
      var o = new T.Mesh(new T.TorusGeometry(r[0], 0.014, 6, 120), m);
      o.rotation.set(r[2], r[3], 0); ringMats.push(m); rings.push(o); brain.add(o);
    });
    brain.add(shell, inner, halo);

    /* --- Drift rays (Without) --- */
    var rays = [];
    for (i = 0; i < 26; i++) {
      var rg = new T.BufferGeometry(); rg.setAttribute("position", new T.BufferAttribute(new Float32Array(9), 3));
      var line = new T.Line(rg, new T.LineBasicMaterial(additive({ color: C.amber, opacity: 0 })));
      line.frustumCulled = false; world.add(line);
      rays.push({ line: line, live: false, head: 0, pts: [new T.Vector3(), new T.Vector3(), new T.Vector3()], len: [0, 0], hit: false, g: null });
    }

    /* --- Lock beam (With): two segments × (core + glow) cylinders --- */
    var cyl = new T.CylinderGeometry(1, 1, 1, 12, 1, true);
    function beamPart(color, op) {
      var m = new T.Mesh(cyl, new T.MeshBasicMaterial(additive({ color: color, opacity: op })));
      m.visible = false; m.frustumCulled = false; world.add(m); return m;
    }
    var beam = [
      { core: beamPart(C.gold, 1), glow: beamPart(C.amber, 0.28) },
      { core: beamPart(C.white, 1), glow: beamPart(C.green, 0.32) }
    ];
    var lockRings = [0, 1].map(function () {
      var m = new T.Mesh(new T.RingGeometry(0.42, 0.5, 48), new T.MeshBasicMaterial(additive({ color: C.green, opacity: 0, side: T.DoubleSide })));
      world.add(m); return m;
    });
    var targetGlow = sprite(C.green, 1.6, 0); world.add(targetGlow);
    var shock = new T.Mesh(new T.RingGeometry(0.9, 1.0, 64), new T.MeshBasicMaterial(additive({ color: C.gold, opacity: 0, side: T.DoubleSide })));
    world.add(shock);
    var beamT = -1, shockT = -1;

    /* ---------------- helpers ---------------- */
    var up = new T.Vector3(0, 1, 0), tmp = new T.Vector3(), tmp2 = new T.Vector3(), tmp3 = new T.Vector3(), targetW = new T.Vector3();
    function placeSeg(m, a, b, r) {
      tmp.subVectors(b, a); var len = tmp.length();
      if (len < 1e-4) { m.visible = false; return; }
      m.visible = true; m.position.copy(a).addScaledVector(tmp, 0.5);
      m.quaternion.setFromUnitVectors(up, tmp.normalize()); m.scale.set(r, len, r);
    }
    function backOut(x) { var c = 1.6; x = clamp01(x); return x <= 0 ? 0 : 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); }

    /* Project the verified node (targetW) through the camera to stage pixels and park the
       callout pill beside it — above the node when there is room, below when there is not,
       and always clamped so it never clips (1440 desktop or a 390 phone). */
    var lockSize = { w: 0, h: 0 }, viewSize = { w: 800, h: 450 }, lockOn = null;
    function placeLock(on) {
      if (on !== lockOn) { lockOn = on; root.classList.toggle("is-locked", on); }
      if (!hud.lock) return;
      if (!lockSize.w) { lockSize.w = hud.lock.offsetWidth; lockSize.h = hud.lock.offsetHeight; }
      camera.updateMatrixWorld(); // lookAt() ran this frame; refresh matrixWorldInverse before projecting
      tmp.copy(targetW).project(camera);
      var px = (tmp.x * 0.5 + 0.5) * viewSize.w, py = (-tmp.y * 0.5 + 0.5) * viewSize.h, pad = 10, gap = 22;
      var x = Math.max(pad, Math.min(viewSize.w - lockSize.w - pad, px - lockSize.w / 2));
      var y = py - gap - lockSize.h;
      if (y < pad) y = py + gap;
      y = Math.max(pad, Math.min(viewSize.h - lockSize.h - pad, y));
      hud.lock.style.transform = "translate3d(" + x.toFixed(1) + "px," + y.toFixed(1) + "px,0)";
    }

    function layout() {
      var w = view.clientWidth || 800, h = view.clientHeight || 450, asp = w / h;
      renderer.setSize(w, h, false);
      viewSize.w = w; viewSize.h = h; lockSize.w = 0;
      camera.aspect = asp;
      var portrait = asp < 1.15;
      L.agent.set(portrait ? -2.4 : -7.4, portrait ? -6.0 : -1.6, 1.5);
      L.spread.set(portrait ? 4.2 : 6.6, portrait ? 5.0 : 3.9, 3.6);
      L.R = portrait ? 3.4 : 4.1;
      var halfV = portrait ? Math.max(5.4 / asp, 7.6) : Math.max(9.2 / asp, 5.4);
      camera.userData.dist = halfV / Math.tan((camera.fov / 2) * Math.PI / 180);
      camera.updateProjectionMatrix();
    }

    function fireRay() {
      for (var k = 0; k < rays.length; k++) {
        var r = rays[k]; if (r.live) continue;
        var g = ghosts[(Math.random() * ghosts.length) | 0];
        r.pts[0].copy(agent.position);
        r.pts[1].copy(g.position).add(tmp.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.6));
        tmp2.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
        r.pts[2].copy(r.pts[1]).addScaledVector(tmp2, 7 + Math.random() * 5);
        r.len[0] = r.pts[0].distanceTo(r.pts[1]); r.len[1] = r.pts[1].distanceTo(r.pts[2]);
        r.head = 0; r.live = true; r.hit = false; r.g = g;
        r.line.material.color.copy(C.amber);
        return;
      }
    }
    function along(r, d, out) {
      if (d <= r.len[0]) return out.lerpVectors(r.pts[0], r.pts[1], d / r.len[0]);
      return out.lerpVectors(r.pts[1], r.pts[2], Math.min(1, (d - r.len[0]) / r.len[1]));
    }
    function stepRays(dt, active) {
      for (var k = 0; k < rays.length; k++) {
        var r = rays[k]; if (!r.live) { r.line.material.opacity = 0; continue; }
        r.head += dt * 19;
        var total = r.len[0] + r.len[1], tail = Math.max(0, r.head - 3.2);
        if (tail >= total) { r.live = false; r.line.material.opacity = 0; continue; }
        if (!r.hit && r.head >= r.len[0]) {
          r.hit = true; r.g.userData.flash = 1; r.line.material.color.copy(C.red);
        }
        var arr = r.line.geometry.attributes.position.array, h = Math.min(r.head, total);
        along(r, tail, tmp); arr[0] = tmp.x; arr[1] = tmp.y; arr[2] = tmp.z;
        var mid = (tail < r.len[0] && h > r.len[0]) ? r.pts[1] : along(r, (tail + h) / 2, tmp2);
        arr[3] = mid.x; arr[4] = mid.y; arr[5] = mid.z;
        along(r, h, tmp); arr[6] = tmp.x; arr[7] = tmp.y; arr[8] = tmp.z;
        r.line.geometry.attributes.position.needsUpdate = true;
        r.line.material.opacity = (active ? 0.95 : 0.35) * (1 - tail / total);
      }
    }

    /* ---------------- frame ---------------- */
    var clk = 0, last = now(), ptr = { x: 0, y: 0, sx: 0, sy: 0 }, rayClock = 0;
    var cDeep = new T.Color(), cOrd = new T.Color(), cMix = new T.Color();

    function frame(stepDt) {
      // paused = a true freeze-frame: the scene clock stops, so stills never drift
      var dt = state.paused ? 0 : Math.min(0.18, Math.max(0, stepDt));
      clk += dt;
      var t = clk;
      // auto story: Without 3.5s → With 6.5s → Without 4.5s → …
      if (state.auto && !state.hovered && !state.paused) {
        var held = now() - state.modeAt;
        if (state.mode === "without" && held > (state.cycled ? 4.5 : 3.5)) { state.cycled = true; setMode("with"); }
        else if (state.mode === "with" && held > 6.5) setMode("without");
      }
      var w = state.mode === "with";
      state.p = clamp01(state.p + (w ? dt : -dt) / 1.6);
      var e = ease(state.p);
      // quota: refills while grounded; while guessing it sits at the failure figure — no slow countdown
      state.quota += ((w ? 97 : FAIL.quota) - state.quota) * Math.min(1, dt * (w ? 2.2 : 6));
      state.quota = Math.max(4, Math.min(100, state.quota));

      // camera: damped parallax + slow drift (+ faint tremor while drifting; none under reduced motion)
      ptr.sx += (ptr.x - ptr.sx) * Math.min(1, dt * 3); ptr.sy += (ptr.y - ptr.sy) * Math.min(1, dt * 3);
      var dist = camera.userData.dist || 18, shake = reduce ? 0 : (1 - e) * 0.05;
      camera.position.set(ptr.sx * 2.4 + Math.sin(t * 0.17) * 0.6 + (Math.random() - 0.5) * shake,
        -ptr.sy * 1.6 + Math.cos(t * 0.13) * 0.35 + (Math.random() - 0.5) * shake, dist);
      camera.lookAt(0, 0, 0);

      // agent: twitchy without, steady with
      agent.position.set(L.agent.x + Math.sin(t * 7.1) * 0.12 * (1 - e), L.agent.y + Math.cos(t * 5.3) * 0.12 * (1 - e), L.agent.z);
      agentCore.rotation.set(t * 1.3, t * 0.9, 0);
      agentCore.material.color.copy(C.amber).lerp(C.gold, e);

      // repo particles: chaos cloud ⇄ geodesic sphere (staggered spring)
      cloud.rotation.y = t * (0.05 + 0.08 * e); cloud.rotation.x = Math.sin(t * 0.21) * 0.25 * (1 - e);
      for (var k = 0; k < N; k++) {
        var s = seeds[k], li = backOut(clamp01(e * 1.35 - s.delay));
        var cx = (s.base.x + Math.sin(t * s.sp + s.ph) * 0.22) * L.spread.x;
        var cy = (s.base.y + Math.cos(t * s.sp * 1.3 + s.ph) * 0.2) * L.spread.y;
        var cz = (s.base.z + Math.sin(t * s.sp * 0.7 + s.ph * 2) * 0.2) * L.spread.z;
        var o = order[k], R = L.R * (1 + Math.sin(t * 1.4 + k) * 0.012);
        pos[k * 3] = cx + (o.x * R - cx) * li; pos[k * 3 + 1] = cy + (o.y * R - cy) * li; pos[k * 3 + 2] = cz + (o.z * R - cz) * li;
        cDeep.copy(C.amber).lerp(C.red, s.warm * 0.55).multiplyScalar(0.85 + 0.3 * Math.sin(t * 3 + s.ph));
        cOrd.copy(C.cyan).lerp(C.green, (o.y + 1) / 2).multiplyScalar(0.85);
        if (k === tgt) cOrd.copy(C.green).multiplyScalar(1.6);
        cMix.copy(cDeep).lerp(cOrd, clamp01(li));
        col[k * 3] = cMix.r; col[k * 3 + 1] = cMix.g; col[k * 3 + 2] = cMix.b;
      }
      pGeo.attributes.position.needsUpdate = true; pGeo.attributes.color.needsUpdate = true;
      for (k = 0; k < edges.length; k++) { var pi = edges[k] * 3; ePos[k * 3] = pos[pi]; ePos[k * 3 + 1] = pos[pi + 1]; ePos[k * 3 + 2] = pos[pi + 2]; }
      eGeo.attributes.position.needsUpdate = true;
      eMat.opacity = Math.pow(e, 2.4) * 0.32;

      // ghosts tumble + flash on impact, dissolve as the Brain ignites
      ghosts.forEach(function (g, gi) {
        var u = g.userData; u.flash = Math.max(0, u.flash - dt * 3);
        g.position.set(u.home.x * L.spread.x + Math.sin(t * 0.6 + gi) * 0.4, u.home.y * L.spread.y + Math.cos(t * 0.5 + gi) * 0.4, u.home.z * L.spread.z);
        g.rotation.set(t * u.spin, t * u.spin * 0.7, t * 0.3);
        g.scale.setScalar(Math.max(0.001, (1 + u.flash * 0.45) * (1 - e * 0.85)));
        g.material.opacity = (0.75 + u.flash * 0.25) * (1 - e);
        g.visible = e < 0.99;
      });

      // rays fire only while drifting
      rayClock += dt;
      if (!w && e < 0.4 && rayClock > 0.1 && !state.paused) { rayClock = 0; fireRay(); }
      stepRays(dt, !w);

      // brain core ignites
      var b = backOut((e - 0.12) / 0.88);
      brain.scale.setScalar(Math.max(0.001, b)); brain.visible = e > 0.01;
      shell.rotation.set(t * 0.31, t * 0.42, 0); inner.rotation.set(-t * 0.5, t * 0.27, t * 0.2);
      rings[0].rotation.z = t * 0.6; rings[1].rotation.z = -t * 0.45; rings[2].rotation.x = 1.3 + t * 0.3;
      shellMat.opacity = 0.85 * e; innerMat.opacity = (0.45 + Math.sin(t * 2.2) * 0.1) * e;
      ringMats.forEach(function (m) { m.opacity = 0.6 * e; });
      halo.material.opacity = (0.55 + Math.sin(t * 1.8) * 0.12) * e;

      // lock beam: agent → core → verified node, drawn in 0.28s, re-fires every 3.2s
      cloud.updateMatrixWorld();
      targetW.set(pos[tgt * 3], pos[tgt * 3 + 1], pos[tgt * 3 + 2]).applyMatrix4(cloud.matrixWorld);
      if (w && e > 0.92 && beamT < 0) beamT = state.paused ? 1.2 : 0;
      if (!w) { beamT = -1; state.locked = false; }
      var bOn = beamT >= 0;
      if (bOn) beamT += dt;
      if (beamT > 3.2) beamT = 0;
      var draw = bOn ? Math.min(1, beamT / 0.28) : 0, fade = bOn ? (beamT > 2.6 ? 1 - (beamT - 2.6) / 0.6 : 1) : 0;
      var f1 = Math.min(1, draw * 2), f2 = Math.max(0, draw * 2 - 1);
      var corePos = brain.position;
      tmp2.lerpVectors(agent.position, corePos, f1);
      placeSeg(beam[0].core, agent.position, tmp2, 0.035); placeSeg(beam[0].glow, agent.position, tmp2, 0.13);
      tmp3.lerpVectors(corePos, targetW, f2);
      placeSeg(beam[1].core, corePos, tmp3, 0.03); placeSeg(beam[1].glow, corePos, tmp3, 0.12);
      beam.forEach(function (seg) {
        seg.core.material.opacity = fade * (0.9 + Math.sin(t * 30) * 0.08); seg.glow.material.opacity = fade * 0.3;
        if (!bOn) { seg.core.visible = false; seg.glow.visible = false; }
      });
      var locked = bOn && draw >= 1;
      if (locked) state.locked = true;
      targetGlow.position.copy(targetW); targetGlow.material.opacity = locked ? 0.95 * fade : 0;
      targetGlow.scale.setScalar(1.4 + (locked ? Math.sin(t * 6) * 0.2 : 0));
      lockRings.forEach(function (m, ri) {
        var lt = locked ? (((beamT - 0.28 + ri * 0.45) % 0.9) + 0.9) % 0.9 / 0.9 : 0;
        m.position.copy(targetW); m.quaternion.copy(camera.quaternion);
        m.scale.setScalar(0.4 + lt * 2.4); m.material.opacity = locked ? (1 - lt) * 0.9 * fade : 0;
      });

      // source-path pill: pinned to the projected lock point, clamped inside the stage
      placeLock(w && state.locked);

      // click shockwave
      if (shockT >= 0) {
        shockT += dt; var st = shockT / 0.9;
        shock.position.copy(w ? corePos : agent.position); shock.quaternion.copy(camera.quaternion);
        shock.scale.setScalar(0.5 + st * 6); shock.material.opacity = Math.max(0, 1 - st) * 0.8;
        shock.material.color.copy(w ? C.green : C.amber);
        if (st >= 1) { shockT = -1; shock.material.opacity = 0; }
      }

      renderer.render(scene, camera);
      updateHud(false);
    }

    fx = {
      still: function () { renderStill(); },
      refresh: function () { refreshRun(); if (!running) renderStill(); },
      onMode: function (m) {
        if (m === "with") beamT = -1;
        if (state.paused) rays.forEach(function (r) { r.live = false; }); // no half-flown rays in a snapped still
      },
      pulse: function () {
        if (state.paused) return;
        shockT = 0;
        if (state.mode === "without") { for (var k = 0; k < 8; k++) fireRay(); }
        else if (state.p > 0.92) beamT = 0;
      }
    };

    function renderStill() { last = now(); frame(0.016); }

    /* ---------------- loop control (one rAF, paused off-screen / hidden tab) ---------------- */
    var visible = false, running = false, minGap = isSoft ? 0.045 : 0;
    function tick() {
      var n = now();
      if (minGap && n - last < minGap) return;
      frame(n - last); last = n;
    }
    function setRunning(on) {
      if (on === running) return;
      running = on; last = now();
      renderer.setAnimationLoop(on ? tick : null);
    }
    function refreshRun() { setRunning(visible && !document.hidden && !state.paused); }

    layout();
    if ("ResizeObserver" in window) new ResizeObserver(function () { layout(); if (!running) renderStill(); }).observe(view);
    else window.addEventListener("resize", function () { layout(); if (!running) renderStill(); });
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (ents) {
        visible = ents[0].isIntersecting;
        if (visible && !state.started) { state.started = true; state.modeAt = now(); }
        refreshRun();
      }, { threshold: 0.05 }).observe(view);
    } else { visible = true; state.started = true; }
    document.addEventListener("visibilitychange", refreshRun);

    view.addEventListener("pointermove", function (ev) {
      var r = view.getBoundingClientRect(); if (!r.width) return;
      ptr.x = (ev.clientX - r.left) / r.width - 0.5; ptr.y = (ev.clientY - r.top) / r.height - 0.5;
    });
    view.addEventListener("pointerenter", function (ev) { if (ev.pointerType === "mouse") state.hovered = true; });
    view.addEventListener("pointerleave", function () {
      ptr.x = 0; ptr.y = 0; state.hovered = false;
      if (state.auto) state.modeAt = Math.max(state.modeAt, now() - 1.5);
    });
    syncControls();
    updateHud(true);
    renderStill();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { lockSize.w = 0; if (!running) renderStill(); });
    refreshRun();
  }
})();
