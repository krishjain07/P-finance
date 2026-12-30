/* SquashToggle — Tactile rubber spring physics for toggles, switches, filter pills & icon toggles */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});

  const TARGET_SELECTOR = [
    '[data-squash-toggle]',
    '.status-pill-btn',
    '.notif-filter-btn',
    '.bills-hist-filter-btn',
    '.an-rhythm-btn',
    '.theme-opt-btn',
    '.qa-split-mode-btn',
    '.qa-group-pill-btn',
    '.lb-kind-btn',
    '.lb-borrow-mode-btn',
    '.inv-action-btn',
    '.res-filter-btn',
    '.hist-quick-filter-btn',
    '.inv-hide-zero-btn',
    '#header-privacy-btn',
    '#rail-theme-btn',
    '#toggle-settled-people',
    '[data-bill-toggle-pause]',
    '[data-autopay-toggle]',
    '[data-ri-toggle]',
    '[data-toggle-w-arch]',
    '[data-toggle-p-arch]',
  ].join(', ');

  let activePressEl = null;
  let activeKind = 'pill';
  const activeAnims = new WeakMap();

  function cancelAnim(el) {
    const prev = activeAnims.get(el);
    if (prev) {
      try {
        prev.cancel();
      } catch (_) {}
      activeAnims.delete(el);
    }
  }

  function detectKind(el) {
    if (el.dataset.squashKind) return el.dataset.squashKind;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w > 0 && Math.abs(w - h) <= 4 && w <= 56) return 'icon';
    return 'pill';
  }

  function squashElement(el) {
    if (!el || el.disabled || Motion.prefersReducedMotion()) return;
    cancelAnim(el);
    const kind = detectKind(el);
    activePressEl = el;
    activeKind = kind;
    const targetTransform = kind === 'icon' ? 'scale(0.93)' : 'scaleX(1.06) scaleY(0.92)';
    const anim = Motion.safeAnimate(
      el,
      [{ transform: 'scaleX(1) scaleY(1)' }, { transform: targetTransform }],
      { duration: 90, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
    );
    if (anim) activeAnims.set(el, anim);
  }

  function bounceElement(el, kindOverride) {
    if (!el || !el.isConnected || Motion.prefersReducedMotion()) return;
    cancelAnim(el);
    const kind = kindOverride || detectKind(el);
    const startX = kind === 'icon' ? 0.93 : 1.06;
    const startY = kind === 'icon' ? 0.93 : 0.92;
    const { frames, durationMs } = Motion.generateSpringScaleFrames(startX, startY, {
      stiffness: 420,
      damping: 22,
      mass: 0.7,
      durationSec: 0.38,
      velocityX: kind === 'icon' ? 1.2 : -1.4,
      velocityY: kind === 'icon' ? 1.2 : 1.4,
    });
    const anim = Motion.safeAnimate(el, frames, { duration: durationMs, easing: 'linear', fill: 'none' });
    if (anim) {
      activeAnims.set(el, anim);
      anim.onfinish = () => {
        if (activeAnims.get(el) === anim) activeAnims.delete(el);
      };
    }
  }

  function bounceBySelector(selector, kindOverride = 'pill') {
    if (Motion.prefersReducedMotion()) return;
    requestAnimationFrame(() => {
      const target = typeof selector === 'string' ? document.querySelector(selector) : selector;
      if (target) bounceElement(target, kindOverride);
    });
  }

  let wired = false;
  function initGlobal() {
    if (wired) return;
    wired = true;

    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const target = e.target instanceof Element ? e.target : null;
        const el = target?.closest(TARGET_SELECTOR);
        if (!el || el.disabled) return;
        squashElement(el);
      },
      { passive: true }
    );

    const releaseHandler = () => {
      if (!activePressEl) return;
      const el = activePressEl;
      const kind = activeKind;
      activePressEl = null;
      if (el.isConnected) {
        bounceElement(el, kind);
      }
    };

    document.addEventListener('pointerup', releaseHandler, { passive: true });
    document.addEventListener('pointercancel', releaseHandler, { passive: true });

    // Also bounce checkbox switch parents when toggled via label/keyboard
    document.addEventListener('change', (e) => {
      const cb = e.target;
      if (!cb || cb.type !== 'checkbox') return;
      const label = cb.closest('label[data-squash-switch], label.squash-switch-label');
      if (label) bounceElement(label, 'pill');
    });
  }

  Motion.SquashToggle = {
    init: initGlobal,
    squash: squashElement,
    bounce: bounceElement,
    bounceBySelector,
  };
})(window);
