/* ==========================================================================
   OpticalGlass.js — Singleton WebGL SDF Optical Glass Refraction Engine
   Replicates Snell 3D edge refraction (IOR ~1.50), subtle beveled RGB prism
   dispersion, and rigid directional specular rim highlights using ONE shared
   viewport WebGL context (with automatic CSS frosted glass fallback).
   ========================================================================== */
(function (global) {
  'use strict';

  const MAX_LENSES = 24;
  const LENS_SELECTOR = [
    '.optical-glass-elevated',
    '.glass-modal',
    '.optical-glass-pill',
    '.bills-deck-card',
    '.optical-glass-surface',
    '.glass-card',
    '.glass-base',
    '.optical-glass-control',
  ].join(', ');

  const VERT_SRC = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const FRAG_SRC = `
    precision highp float;

    varying vec2 vUv;
    uniform vec2 uResolution;
    uniform float uDpr;
    uniform float uTime;
    uniform float uDark;
    uniform int uCount;
    uniform vec4 uRects[${MAX_LENSES}];
    uniform vec4 uMeta[${MAX_LENSES}];

    float sdRoundedBox(vec2 p, vec2 b, float r) {
      float rad = min(r, min(b.x, b.y));
      vec2 q = abs(p) - b + rad;
      return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - rad;
    }

    vec2 sdRoundedBoxGrad(vec2 p, vec2 b, float r) {
      float eps = 1.25;
      float dx = sdRoundedBox(p + vec2(eps, 0.0), b, r) - sdRoundedBox(p - vec2(eps, 0.0), b, r);
      float dy = sdRoundedBox(p + vec2(0.0, eps), b, r) - sdRoundedBox(p - vec2(0.0, eps), b, r);
      vec2 g = vec2(dx, dy);
      float len = length(g);
      return len > 1e-4 ? g / len : vec2(0.0);
    }

    vec3 sampleAmbient(vec2 px, float dark) {
      vec2 uv = px / max(uResolution, vec2(1.0));
      float wave = sin(uv.x * 3.4 + uTime * 0.18) * cos(uv.y * 2.5 - uTime * 0.13);
      float wave2 = sin((uv.x * 1.15 - uv.y * 0.85) * 4.4 + uTime * 0.14);

      if (dark > 0.5) {
        vec3 voidMid = vec3(0.0667, 0.0824, 0.1333);     // #111522 Void Midnight
        vec3 deepSapphire = vec3(0.1176, 0.1490, 0.2314); // #1E263B Deep Sapphire
        vec3 slateIndigo = vec3(0.1882, 0.2392, 0.3490);  // #303D59 Slate Indigo
        vec3 steelBlue = vec3(0.3255, 0.4000, 0.5176);    // #536684 Steel Blue
        vec3 mistPeri = vec3(0.5961, 0.6627, 0.7686);     // #98A9C4 Mist Periwinkle

        float orbTop = exp(-dot(uv - vec2(0.42 + 0.05 * wave, 0.08), uv - vec2(0.42, 0.08)) * 3.2);
        float orbRight = exp(-dot(uv - vec2(0.84, 0.26 + 0.04 * wave2), uv - vec2(0.84, 0.26)) * 4.2);
        float orbBottom = exp(-dot(uv - vec2(0.16, 0.82 - 0.04 * wave), uv - vec2(0.16, 0.82)) * 3.8);
        float ribbon = smoothstep(-0.25, 0.90, wave * 0.55 + wave2 * 0.45);

        vec3 col = mix(voidMid, deepSapphire, clamp(orbTop * 0.68 + orbBottom * 0.52 + ribbon * 0.22, 0.0, 0.82));
        col = mix(col, slateIndigo, clamp(orbRight * 0.52 + ribbon * 0.20, 0.0, 0.48));
        col += steelBlue * (orbRight * 0.16 + orbTop * 0.12);
        col += mistPeri * (orbTop * 0.055 + ribbon * 0.025);
        return col;
      } else {
        vec3 alabaster = vec3(0.9333, 0.9490, 0.9725);   // #EEF2F8 Cool Alabaster Ice
        vec3 iceTint = vec3(0.8627, 0.8902, 0.9373);     // #DCE3EF Ice White
        vec3 mistPeri = vec3(0.5961, 0.6627, 0.7686);    // #98A9C4 Mist Periwinkle
        vec3 pureWhite = vec3(1.0, 1.0, 1.0);

        float orbTop = exp(-dot(uv - vec2(0.48 + 0.04 * wave, 0.06), uv - vec2(0.48, 0.06)) * 3.2);
        float orbBottomRight = exp(-dot(uv - vec2(0.86, 0.84 + 0.03 * wave2), uv - vec2(0.86, 0.84)) * 3.6);
        float orbLeft = exp(-dot(uv - vec2(0.14, 0.36), uv - vec2(0.14, 0.36)) * 4.0);
        float silk = smoothstep(-0.2, 0.88, wave * 0.5 + wave2 * 0.5);

        vec3 col = mix(alabaster, iceTint, clamp(orbBottomRight * 0.62 + orbLeft * 0.48 + silk * 0.24, 0.0, 0.72));
        col = mix(col, pureWhite, clamp(orbTop * 0.52 + silk * 0.14, 0.0, 0.55));
        col = mix(col, mistPeri, clamp(orbBottomRight * 0.22 + orbLeft * 0.14, 0.0, 0.26));
        return col;
      }
    }

    void main() {
      float invDpr = 1.0 / max(uDpr, 0.5);
      vec2 px = vec2(gl_FragCoord.x * invDpr, uResolution.y - gl_FragCoord.y * invDpr);
      vec3 bg = sampleAmbient(px, uDark);
      vec3 accum = bg;

      vec3 lightDir = normalize(vec3(-0.56, -0.74, 0.38));
      vec3 viewDir = vec3(0.0, 0.0, -1.0);

      for (int i = 0; i < ${MAX_LENSES}; i++) {
        if (i >= uCount) break;
        vec4 r = uRects[i];
        vec4 m = uMeta[i];

        if (abs(px.x - r.x) > r.z + 4.0 || abs(px.y - r.y) > r.w + 4.0) continue;

        float dist = sdRoundedBox(px - r.xy, r.zw, m.x);
        if (dist > 2.0) continue;

        float tier = m.y; // 0=surface, 1=elevated, 2=pill, 3=control
        float opacity = m.z;
        float bevelW = (tier > 1.5) ? 10.5 : 18.0;
        bevelW = min(bevelW, min(r.z, r.w) * 0.78);

        float insideMask = 1.0 - smoothstep(-0.85, 0.65, dist);
        if (insideMask <= 0.001) continue;

        // Sharp edge bevel profile (zero distortion inside center -> crisp tabular typography)
        float edgeDepth = clamp(-dist / max(bevelW, 1.0), 0.0, 1.0);
        float slope = (1.0 - smoothstep(0.0, 1.0, edgeDepth)) * 0.84;

        vec2 grad = sdRoundedBoxGrad(px - r.xy, r.zw, m.x);
        vec3 N = normalize(vec3(grad.x * slope, grad.y * slope, max(0.28, 1.0 - slope * 0.58)));

        // Snell 3D edge refraction (IOR ~1.50) + subtle RGB spectral prism dispersion on beveled edge
        vec3 refR = refract(viewDir, N, 1.0 / 1.476);
        vec3 refG = refract(viewDir, N, 1.0 / 1.500);
        vec3 refB = refract(viewDir, N, 1.0 / 1.524);

        float dispMag = (1.0 - smoothstep(0.0, 1.0, edgeDepth)) * ((tier > 1.5) ? 18.0 : 26.0);
        float rChan = sampleAmbient(px + refR.xy * dispMag, uDark).r;
        float gChan = sampleAmbient(px + refG.xy * dispMag, uDark).g;
        float bChan = sampleAmbient(px + refB.xy * dispMag, uDark).b;
        vec3 refracted = vec3(rChan, gChan, bChan);

        // Directional top-left rigid specular highlight + subtle bottom-right sapphire caustic rim
        vec3 H = normalize(lightDir + vec3(0.0, 0.0, 1.0));
        float spec = pow(max(dot(N, H), 0.0), 22.0);
        float topLeftBias = clamp(-grad.x * 0.48 - grad.y * 0.68 + 0.36, 0.0, 1.0);
        float botRightBias = clamp(grad.x * 0.45 + grad.y * 0.55 + 0.15, 0.0, 1.0);
        float rimBand = smoothstep(3.4, 0.0, abs(dist + 1.1));
        float crispLine = smoothstep(1.3, 0.0, abs(dist + 0.35));

        vec3 specCol = (uDark > 0.5)
          ? vec3(0.8627, 0.8902, 0.9373)   // #DCE3EF Ice White crystal catch
          : vec3(1.0, 1.0, 1.0);
        vec3 prismCol = (uDark > 0.5)
          ? vec3(0.5961, 0.6627, 0.7686)   // #98A9C4 Mist Periwinkle bounce
          : vec3(0.5961, 0.6627, 0.7686);

        vec3 rimLight = specCol * (spec * rimBand * topLeftBias * (uDark > 0.5 ? 0.32 : 0.48));
        rimLight += specCol * (crispLine * topLeftBias * (uDark > 0.5 ? 0.11 : 0.18));
        rimLight += prismCol * (crispLine * botRightBias * (uDark > 0.5 ? 0.08 : 0.12));

        // Crystal tint (Midnight Sapphire in dark mode, Alabaster Ice in light mode)
        vec3 tint = (uDark > 0.5)
          ? vec3(0.1176, 0.1490, 0.2314)   // #1E263B Deep Sapphire
          : vec3(1.0, 1.0, 1.0);
        float tintWeight = (tier > 0.5 && tier < 1.5)
          ? (uDark > 0.5 ? 0.44 : 0.56)
          : (uDark > 0.5 ? 0.20 : 0.34);

        vec3 lensCol = mix(refracted, tint, tintWeight) + rimLight;
        float wMask = insideMask * opacity;
        accum = mix(accum, lensCol, wMask * 0.82);
      }

      gl_FragColor = vec4(accum, 1.0);
    }
  `;

  let canvas = null;
  let gl = null;
  let program = null;
  let buffer = null;
  let uniforms = null;

  let disposed = false;
  let contextLost = false;
  let dirty = true;
  let rafId = 0;
  let driftTimer = 0;
  let scrollIdleTimer = 0;
  let activeScrolling = false;
  let startTs = performance.now();
  let ro = null;
  let mo = null;

  function prefersReducedMotion() {
    try {
      return Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  function prefersReducedTransparency() {
    try {
      return Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-transparency: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  function setFallbackMode(enabled) {
    try {
      const root = document.documentElement;
      const wantFallback = Boolean(enabled);
      const wantActive = !wantFallback;
      if (root.classList.contains('optical-fallback') !== wantFallback) {
        root.classList.toggle('optical-fallback', wantFallback);
      }
      if (root.classList.contains('optical-webgl-active') !== wantActive) {
        root.classList.toggle('optical-webgl-active', wantActive);
      }
    } catch (_) {}
  }

  function hasLiveContext() {
    return Boolean(!disposed && !contextLost && gl && program && !(typeof gl.isContextLost === 'function' && gl.isContextLost()));
  }

  function compileShader(context, type, src) {
    const sh = context.createShader(type);
    if (!sh) return null;
    context.shaderSource(sh, src);
    context.compileShader(sh);
    if (!context.getShaderParameter(sh, context.COMPILE_STATUS)) {
      context.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createGlPipeline(context) {
    const vs = compileShader(context, context.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(context, context.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return false;

    const prog = context.createProgram();
    if (!prog) {
      context.deleteShader(vs);
      context.deleteShader(fs);
      return false;
    }
    context.attachShader(prog, vs);
    context.attachShader(prog, fs);
    context.linkProgram(prog);
    context.deleteShader(vs);
    context.deleteShader(fs);

    if (!context.getProgramParameter(prog, context.LINK_STATUS)) {
      context.deleteProgram(prog);
      return false;
    }

    const buf = context.createBuffer();
    context.bindBuffer(context.ARRAY_BUFFER, buf);
    context.bufferData(context.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), context.STATIC_DRAW);

    const posLoc = context.getAttribLocation(prog, 'aPos');
    context.enableVertexAttribArray(posLoc);
    context.vertexAttribPointer(posLoc, 2, context.FLOAT, false, 0, 0);

    program = prog;
    buffer = buf;
    uniforms = {
      res: context.getUniformLocation(prog, 'uResolution'),
      dpr: context.getUniformLocation(prog, 'uDpr'),
      time: context.getUniformLocation(prog, 'uTime'),
      dark: context.getUniformLocation(prog, 'uDark'),
      count: context.getUniformLocation(prog, 'uCount'),
      rects: context.getUniformLocation(prog, 'uRects[0]'),
      meta: context.getUniformLocation(prog, 'uMeta[0]'),
    };
    return true;
  }

  function resizeCanvas() {
    if (!canvas || !gl) return;
    const dpr = Math.min(global.devicePixelRatio || 1, 1.75);
    const w = Math.max(1, Math.floor(global.innerWidth * dpr));
    const h = Math.max(1, Math.floor(global.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    return dpr;
  }

  function parseRadiusPx(cs, w, h) {
    const raw = cs.borderTopLeftRadius || cs.borderRadius || '16px';
    if (raw.endsWith('%')) {
      return (parseFloat(raw) / 100) * Math.min(w, h);
    }
    return Math.max(0, parseFloat(raw) || 0);
  }

  function collectVisibleLenses() {
    const vw = global.innerWidth || 1280;
    const vh = global.innerHeight || 720;
    const nodes = document.querySelectorAll(LENS_SELECTOR);
    const candidates = [];

    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (!el.isConnected || el.offsetParent === null) {
        const pos = el.style?.position;
        if (pos !== 'fixed' && getComputedStyle(el).position !== 'fixed') continue;
      }
      if (el.classList.contains('hidden') || el.getAttribute('aria-hidden') === 'true') continue;

      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12) continue;
      if (r.bottom < -16 || r.top > vh + 16 || r.right < -16 || r.left > vw + 16) continue;

      const cs = getComputedStyle(el);
      const op = Number(cs.opacity || 1);
      if (cs.visibility === 'hidden' || op <= 0.02) continue;

      let tier = 0;
      let priority = 10;
      if (el.classList.contains('optical-glass-elevated') || el.classList.contains('glass-modal')) {
        tier = 1;
        priority = 40;
      } else if (el.classList.contains('optical-glass-pill') || el.classList.contains('glass-base')) {
        tier = 2;
        priority = 30;
      } else if (el.classList.contains('bills-deck-card')) {
        tier = 0;
        priority = el.classList.contains('is-front') ? 26 : 18;
      } else if (el.classList.contains('optical-glass-surface') || el.classList.contains('glass-card')) {
        tier = 0;
        priority = 20;
      } else {
        tier = 3;
        priority = 8;
      }

      candidates.push({ el, r, cs, op, tier, priority, domIdx: i });
    }

    // Retain highest-priority lenses first, then draw back-to-front so elevated overlays composite last
    candidates.sort((a, b) => (b.priority - a.priority) || (a.domIdx - b.domIdx));
    const selected = candidates.slice(0, MAX_LENSES);
    selected.sort((a, b) => (a.priority - b.priority) || (a.domIdx - b.domIdx));

    const rects = new Float32Array(MAX_LENSES * 4);
    const meta = new Float32Array(MAX_LENSES * 4);
    const count = selected.length;

    for (let c = 0; c < count; c++) {
      const { r, cs, op, tier } = selected[c];
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const hw = r.width * 0.5;
      const hh = r.height * 0.5;
      const radius = parseRadiusPx(cs, r.width, r.height);

      const idx = c * 4;
      rects[idx] = cx;
      rects[idx + 1] = cy;
      rects[idx + 2] = hw;
      rects[idx + 3] = hh;

      meta[idx] = radius;
      meta[idx + 1] = tier;
      meta[idx + 2] = Math.min(1, op);
      meta[idx + 3] = 1.0;
    }

    return { count, rects, meta };
  }

  function drawFrame(now) {
    rafId = 0;
    if (!hasLiveContext()) {
      if (contextLost || (gl && typeof gl.isContextLost === 'function' && gl.isContextLost())) {
        contextLost = true;
        setFallbackMode(true);
      }
      return;
    }

    if (prefersReducedTransparency()) {
      setFallbackMode(true);
      canvas.style.display = 'none';
      return;
    }
    if (canvas.style.display === 'none') {
      canvas.style.display = '';
    }
    setFallbackMode(false);

    const dpr = resizeCanvas() || 1;
    const isDark = document.documentElement.classList.contains('dark') ? 1.0 : 0.0;
    const elapsed = prefersReducedMotion() ? 0.0 : (now - startTs) * 0.001;
    const { count, rects, meta } = collectVisibleLenses();

    gl.useProgram(program);
    gl.uniform2f(uniforms.res, global.innerWidth, global.innerHeight);
    gl.uniform1f(uniforms.dpr, dpr);
    gl.uniform1f(uniforms.time, elapsed);
    gl.uniform1f(uniforms.dark, isDark);
    gl.uniform1i(uniforms.count, count);
    gl.uniform4fv(uniforms.rects, rects);
    gl.uniform4fv(uniforms.meta, meta);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    dirty = false;

    // Gentle ambient refraction drift only while tab is active & reduced-motion is off
    if (!document.hidden && !prefersReducedMotion()) {
      if (activeScrolling) {
        rafId = requestAnimationFrame(drawFrame);
      } else {
        if (driftTimer) clearTimeout(driftTimer);
        driftTimer = setTimeout(() => {
          driftTimer = 0;
          if (!disposed && !rafId && !document.hidden) {
            rafId = requestAnimationFrame(drawFrame);
          }
        }, 64);
      }
    }
  }

  function scheduleRender() {
    if (!hasLiveContext()) return;
    dirty = true;
    if (!rafId) {
      rafId = requestAnimationFrame(drawFrame);
    }
  }

  function onScrollOrResize() {
    activeScrolling = true;
    if (scrollIdleTimer) clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => {
      activeScrolling = false;
    }, 160);
    scheduleRender();
  }

  function onVisibilityChange() {
    if (!document.hidden) scheduleRender();
    else {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (driftTimer) {
        clearTimeout(driftTimer);
        driftTimer = 0;
      }
    }
  }

  function onContextLost(e) {
    e.preventDefault();
    contextLost = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (driftTimer) {
      clearTimeout(driftTimer);
      driftTimer = 0;
    }
    setFallbackMode(true);
  }

  function onContextRestored() {
    if (disposed || !gl) return;
    if (createGlPipeline(gl)) {
      contextLost = false;
      setFallbackMode(false);
      scheduleRender();
    } else {
      contextLost = true;
      setFallbackMode(true);
    }
  }

  function onPageHide(e) {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (driftTimer) {
      clearTimeout(driftTimer);
      driftTimer = 0;
    }
    if (!e || !e.persisted) {
      destroy();
    }
  }

  function onPageShow(e) {
    if (disposed) return;
    if (e && e.persisted) {
      if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) {
        contextLost = true;
        setFallbackMode(true);
      } else {
        scheduleRender();
      }
    }
  }

  function init() {
    if (disposed) return;
    if (canvas && gl) {
      scheduleRender();
      return;
    }

    canvas = document.getElementById('optical-glass-viewport');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'optical-glass-viewport';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;';
      const ambient = document.getElementById('ambient-canvas');
      if (ambient && ambient.parentNode) {
        ambient.parentNode.insertBefore(canvas, ambient.nextSibling);
      } else {
        document.body.prepend(canvas);
      }
    }

    if (prefersReducedTransparency()) {
      setFallbackMode(true);
      canvas.style.display = 'none';
      return;
    }

    const ctxOpts = { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' };
    try {
      gl = canvas.getContext('webgl2', ctxOpts) || canvas.getContext('webgl', ctxOpts) || canvas.getContext('experimental-webgl', ctxOpts);
    } catch (_) {
      gl = null;
    }

    if (!gl || !createGlPipeline(gl)) {
      gl = null;
      canvas.style.display = 'none';
      setFallbackMode(true);
      return;
    }

    contextLost = false;
    setFallbackMode(false);

    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);

    global.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
    global.addEventListener('resize', onScrollOrResize, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);

    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => scheduleRender());
      ro.observe(document.documentElement);
    }
    if (typeof MutationObserver === 'function') {
      mo = new MutationObserver(() => scheduleRender());
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      if (document.body) {
        mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
      }
    }

    global.addEventListener('pagehide', onPageHide);
    global.addEventListener('pageshow', onPageShow);
    scheduleRender();
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (driftTimer) clearTimeout(driftTimer);
    if (scrollIdleTimer) clearTimeout(scrollIdleTimer);
    rafId = 0;
    driftTimer = 0;
    ro?.disconnect();
    mo?.disconnect();
    canvas?.removeEventListener('webglcontextlost', onContextLost);
    canvas?.removeEventListener('webglcontextrestored', onContextRestored);
    global.removeEventListener('scroll', onScrollOrResize, { capture: true });
    global.removeEventListener('resize', onScrollOrResize);
    global.removeEventListener('pagehide', onPageHide);
    global.removeEventListener('pageshow', onPageShow);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (gl) {
      try {
        if (buffer) gl.deleteBuffer(buffer);
        if (program) gl.deleteProgram(program);
      } catch (_) {}
      gl = null;
    }
    program = null;
    buffer = null;
    uniforms = null;
  }

  global.FinOpticalGlass = {
    init,
    sync: scheduleRender,
    refreshTheme: scheduleRender,
    destroy,
    isActive: () => Boolean(hasLiveContext() && !prefersReducedTransparency()),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})(window);
