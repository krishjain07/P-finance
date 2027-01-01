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
    '.optical-glass-surface',
    '.optical-glass-elevated',
    '.optical-glass-pill',
    '.optical-glass-control',
    '.bills-deck-card',
    '.glass-card',
    '.glass-modal',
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
      float wave = sin(uv.x * 3.1 + uTime * 0.16) * cos(uv.y * 2.4 - uTime * 0.12);
      float wave2 = sin((uv.x + uv.y) * 4.2 - uTime * 0.11);

      if (dark > 0.5) {
        vec3 base = vec3(0.0902, 0.1451, 0.1216);      // #17251F Obsidian Forest
        vec3 pine = vec3(0.2039, 0.2941, 0.2275);      // #344B3A Deep Pine
        vec3 champ = vec3(0.8392, 0.7882, 0.6039);     // #D6C99A Champagne Sand

        float gTop = exp(-dot(uv - vec2(0.48 + 0.04 * wave, 0.04), uv - vec2(0.48, 0.04)) * 3.6);
        float ribbon = smoothstep(-0.2, 0.85, wave * 0.55 + wave2 * 0.45) * (1.0 - uv.y * 0.65);
        float warmPocket = exp(-dot(uv - vec2(0.82, 0.18 + 0.03 * wave2), uv - vec2(0.82, 0.18)) * 5.2);

        vec3 col = mix(base, pine, clamp(gTop * 0.46 + ribbon * 0.16, 0.0, 0.52));
        col += champ * (warmPocket * 0.065 + gTop * 0.025);
        return col;
      } else {
        vec3 cream = vec3(0.9451, 0.9216, 0.8667);     // #F1EBDD Warm Cream
        vec3 alabaster = vec3(0.9960, 0.9920, 0.9760); // #FFFDF9 Alabaster silk
        vec3 champ = vec3(0.8392, 0.7882, 0.6039);     // #D6C99A Champagne wash
        vec3 pineWash = vec3(0.2039, 0.2941, 0.2275);  // #344B3A subtle pine trace

        float topGlow = exp(-dot(uv - vec2(0.50 + 0.04 * wave, 0.05), uv - vec2(0.50, 0.05)) * 3.2);
        float cornerWash = exp(-dot(uv - vec2(0.88, 0.90), uv - vec2(0.88, 0.90)) * 4.5);
        float silk = smoothstep(-0.15, 0.9, wave * 0.5 + wave2 * 0.5) * 0.14;

        vec3 col = mix(cream, alabaster, clamp(topGlow * 0.48 + silk, 0.0, 0.55));
        col = mix(col, champ, clamp(topGlow * 0.14 + silk * 0.35, 0.0, 0.16));
        col = mix(col, pineWash, cornerWash * 0.045);
        return col;
      }
    }

    void main() {
      float invDpr = 1.0 / max(uDpr, 0.5);
      vec2 px = vec2(gl_FragCoord.x * invDpr, uResolution.y - gl_FragCoord.y * invDpr);
      vec3 bg = sampleAmbient(px, uDark);
      vec3 accum = bg;
      float lensAlphaSum = 0.0;

      vec3 lightDir = normalize(vec3(-0.56, -0.74, 0.36));
      vec3 viewDir = vec3(0.0, 0.0, -1.0);

      for (int i = 0; i < ${MAX_LENSES}; i++) {
        if (i >= uCount) break;
        vec4 r = uRects[i];
        vec4 m = uMeta[i];

        // Bounding skip
        if (abs(px.x - r.x) > r.z + 4.0 || abs(px.y - r.y) > r.w + 4.0) continue;

        float dist = sdRoundedBox(px - r.xy, r.zw, m.x);
        if (dist > 2.0) continue;

        float tier = m.y; // 0=surface, 1=elevated, 2=pill, 3=control
        float opacity = m.z;
        float bevelW = (tier > 1.5) ? 9.0 : 16.0;
        bevelW = min(bevelW, min(r.z, r.w) * 0.72);

        float insideMask = 1.0 - smoothstep(-0.85, 0.65, dist);
        if (insideMask <= 0.001) continue;

        // Edge bevel profile (strictly zero inside the flat center -> razor sharp typography)
        float edgeDepth = clamp(-dist / max(bevelW, 1.0), 0.0, 1.0);
        float slope = (1.0 - smoothstep(0.0, 1.0, edgeDepth)) * 0.72;

        vec2 grad = sdRoundedBoxGrad(px - r.xy, r.zw, m.x);
        vec3 N = normalize(vec3(grad.x * slope, grad.y * slope, max(0.32, 1.0 - slope * 0.55)));

        // Snell's Law 3D refraction + restrained chromatic dispersion strictly along beveled edges
        vec3 refR = refract(viewDir, N, 1.0 / 1.488);
        vec3 refG = refract(viewDir, N, 1.0 / 1.500);
        vec3 refB = refract(viewDir, N, 1.0 / 1.514);

        float dispMag = (1.0 - smoothstep(0.0, 1.0, edgeDepth)) * ((tier > 1.5) ? 14.0 : 20.0);
        float rChan = sampleAmbient(px + refR.xy * dispMag, uDark).r;
        float gChan = sampleAmbient(px + refG.xy * dispMag, uDark).g;
        float bChan = sampleAmbient(px + refB.xy * dispMag, uDark).b;
        vec3 refracted = vec3(rChan, gChan, bChan);

        // Directional top-left rigid specular rim highlight + subtle opposing lower-right bounce
        vec3 H = normalize(lightDir + vec3(0.0, 0.0, 1.0));
        float spec = pow(max(dot(N, H), 0.0), 26.0);
        float topLeftBias = clamp(-grad.x * 0.45 - grad.y * 0.65 + 0.35, 0.0, 1.0);
        float rimBand = smoothstep(3.2, 0.0, abs(dist + 1.0));
        float crispLine = smoothstep(1.35, 0.0, abs(dist + 0.35));

        vec3 specCol = (uDark > 0.5)
          ? vec3(0.9451, 0.9216, 0.8667)   // Warm Cream crystal rim
          : vec3(1.0, 1.0, 1.0);           // Pure white rim
        vec3 champPrism = (uDark > 0.5)
          ? vec3(0.8392, 0.7882, 0.6039)
          : vec3(0.9451, 0.9216, 0.8667);

        vec3 rimLight = specCol * (spec * rimBand * topLeftBias * (uDark > 0.5 ? 0.24 : 0.42));
        rimLight += champPrism * (crispLine * (uDark > 0.5 ? 0.08 : 0.14));

        // Subtle quiet-luxury glass tint overlay (keeps interior neutral & readable)
        vec3 tint = (uDark > 0.5)
          ? vec3(0.2039, 0.2941, 0.2275)
          : vec3(1.0, 0.9922, 0.9765);
        float tintWeight = (tier > 0.5 && tier < 1.5)
          ? (uDark > 0.5 ? 0.42 : 0.52)
          : (uDark > 0.5 ? 0.18 : 0.30);

        vec3 lensCol = mix(refracted, tint, tintWeight) + rimLight;
        float wMask = insideMask * opacity;
        accum = mix(accum, lensCol, wMask * 0.72);
        lensAlphaSum = max(lensAlphaSum, wMask);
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
    const rects = new Float32Array(MAX_LENSES * 4);
    const meta = new Float32Array(MAX_LENSES * 4);
    let count = 0;

    for (let i = 0; i < nodes.length && count < MAX_LENSES; i++) {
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
      if (cs.visibility === 'hidden' || Number(cs.opacity || 1) <= 0.02) continue;

      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const hw = r.width * 0.5;
      const hh = r.height * 0.5;
      const radius = parseRadiusPx(cs, r.width, r.height);

      let tier = 0;
      if (el.classList.contains('optical-glass-elevated') || el.classList.contains('glass-modal')) tier = 1;
      else if (el.classList.contains('optical-glass-pill')) tier = 2;
      else if (el.classList.contains('optical-glass-control')) tier = 3;

      const idx = count * 4;
      rects[idx] = cx;
      rects[idx + 1] = cy;
      rects[idx + 2] = hw;
      rects[idx + 3] = hh;

      meta[idx] = radius;
      meta[idx + 1] = tier;
      meta[idx + 2] = Math.min(1, Number(cs.opacity || 1));
      meta[idx + 3] = 1.0;
      count++;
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
