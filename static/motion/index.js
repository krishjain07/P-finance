/* Shared Motion Utilities & Namespace Registry (FinLedger Tactile Motion System) */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});

  function prefersReducedMotion() {
    try {
      if (global.__FL_REDUCED_MOTION__ === true) return true;
      return Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  /**
   * Precompute GPU-only transform keyframes for a damped harmonic oscillator spring.
   * Default parameters match Spec §2.3: stiffness 420, damping 22, mass 0.7.
   */
  function generateSpringScaleFrames(startX, startY, opts = {}) {
    const stiffness = opts.stiffness ?? 420;
    const damping = opts.damping ?? 22;
    const mass = opts.mass ?? 0.7;
    const durationSec = opts.durationSec ?? 0.42;
    const steps = opts.steps ?? 24;

    const dt = durationSec / steps;
    let x = startX - 1;
    let y = startY - 1;
    let vx = opts.velocityX ?? -0.8;
    let vy = opts.velocityY ?? 0.8;

    const frames = [];
    for (let i = 0; i <= steps; i++) {
      if (i === steps) {
        frames.push({ transform: 'scaleX(1) scaleY(1)' });
        break;
      }
      const sx = 1 + x;
      const sy = 1 + y;
      frames.push({ transform: `scaleX(${sx.toFixed(4)}) scaleY(${sy.toFixed(4)})` });

      // Sub-step integration (4 sub-steps per frame) for unconditional stability
      const subDt = dt / 4;
      for (let s = 0; s < 4; s++) {
        const ax = (-stiffness * x - damping * vx) / mass;
        const ay = (-stiffness * y - damping * vy) / mass;
        vx += ax * subDt;
        vy += ay * subDt;
        x += vx * subDt;
        y += vy * subDt;
      }
    }
    return { frames, durationMs: Math.round(durationSec * 1000) };
  }

  /**
   * Integrate a 1D damped harmonic oscillator from 0 -> 1 for spring transitions.
   * Defaults match expand/collapse deck spec: stiffness 320, damping 28, mass 0.9.
   */
  function generateSpringProgress(opts = {}) {
    const stiffness = opts.stiffness ?? 320;
    const damping = opts.damping ?? 28;
    const mass = opts.mass ?? 0.9;
    const durationSec = opts.durationSec ?? 0.46;
    const steps = opts.steps ?? 28;

    const dt = durationSec / steps;
    let p = 0; // position (0 -> 1)
    let v = opts.velocity ?? 0;
    const out = [];
    for (let i = 0; i <= steps; i++) {
      if (i === steps) {
        out.push(1);
        break;
      }
      out.push(p);
      const subDt = dt / 4;
      for (let s = 0; s < 4; s++) {
        const a = (stiffness * (1 - p) - damping * v) / mass;
        v += a * subDt;
        p += v * subDt;
      }
    }
    return { values: out, durationMs: Math.round(durationSec * 1000) };
  }

  function safeAnimate(el, keyframes, options) {
    if (!el || typeof el.animate !== 'function') return null;
    try {
      return el.animate(keyframes, options);
    } catch (_) {
      return null;
    }
  }

  Motion.prefersReducedMotion = prefersReducedMotion;
  Motion.generateSpringScaleFrames = generateSpringScaleFrames;
  Motion.generateSpringProgress = generateSpringProgress;
  Motion.safeAnimate = safeAnimate;
})(window);
