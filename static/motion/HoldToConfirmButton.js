/* HoldToConfirmButton — 1300ms linear hold-to-delete guard preventing accidental clicks */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});
  const HOLD_DURATION_MS = 1300;
  const activeStates = new WeakMap(); // buttonEl -> { rafId, startTs, pointerId, keyHeld }
  const activeButtons = new Set();

  function html(opts = {}) {
    const {
      label = 'Delete',
      holdLabel = 'Hold...',
      cls = 'px-2.5 py-1 rounded-lg glass-btn-rose text-xs font-semibold',
      minWidthCls = 'min-w-[68px]',
      attrs = '',
      ariaLabel = 'Hold for 1.3 seconds to delete',
      title = 'Click and hold to delete',
    } = opts;
    return `
      <button type="button" data-hold-confirm="1" data-hold-label="${holdLabel}"
        aria-label="${ariaLabel}" title="${title}"
        class="fl-hold-btn ${minWidthCls} ${cls}" ${attrs}>
        <span class="fl-hold-fill" aria-hidden="true"></span>
        <span class="fl-hold-label">${label}</span>
      </button>`;
  }

  function getParts(btn) {
    return {
      fill: btn.querySelector('.fl-hold-fill'),
      label: btn.querySelector('.fl-hold-label'),
    };
  }

  function resetVisuals(btn, animateRetract = true) {
    const { fill, label } = getParts(btn);
    btn.classList.remove('is-holding');
    btn.style.transform = '';
    if (label && btn.dataset.origLabel !== undefined) {
      label.textContent = btn.dataset.origLabel;
    }
    if (fill) {
      if (animateRetract && !Motion.prefersReducedMotion()) {
        fill.style.transition = 'transform 180ms ease-out, opacity 180ms ease-out';
        fill.style.transform = 'scaleX(0)';
        fill.style.opacity = '0.45';
      } else {
        fill.style.transition = 'none';
        fill.style.transform = 'scaleX(0)';
        fill.style.opacity = '0';
      }
    }
  }

  function cancelHold(btn, animateRetract = true) {
    const st = activeStates.get(btn);
    if (!st) return;
    if (st.rafId) cancelAnimationFrame(st.rafId);
    activeStates.delete(btn);
    activeButtons.delete(btn);
    resetVisuals(btn, animateRetract);
  }

  function completeHold(btn) {
    const st = activeStates.get(btn);
    if (st?.rafId) cancelAnimationFrame(st.rafId);
    activeStates.delete(btn);
    activeButtons.delete(btn);

    btn.dataset.holdJustConfirmed = '1';
    setTimeout(() => {
      if (btn.isConnected) delete btn.dataset.holdJustConfirmed;
    }, 180);

    resetVisuals(btn, false);
    if (!Motion.prefersReducedMotion()) {
      Motion.safeAnimate(
        btn,
        [{ transform: 'scale(0.96)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }],
        { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }

    btn.dispatchEvent(
      new CustomEvent('fl:hold-confirm', {
        bubbles: true,
        detail: { element: btn },
      })
    );
  }

  function startHold(btn, meta = {}) {
    if (!btn || btn.disabled || activeStates.has(btn)) return;
    const { fill, label } = getParts(btn);
    if (label) {
      if (btn.dataset.origLabel === undefined) {
        btn.dataset.origLabel = label.textContent.trim();
      }
      label.textContent = btn.dataset.holdLabel || 'Hold...';
    }

    btn.classList.add('is-holding');
    if (!Motion.prefersReducedMotion()) {
      btn.style.transform = 'scale(0.96)';
    }
    if (fill) {
      fill.style.transition = 'none';
      fill.style.opacity = '1';
      fill.style.transform = 'scaleX(0)';
    }

    const duration = Number(btn.dataset.holdMs) || HOLD_DURATION_MS;
    const st = {
      rafId: 0,
      startTs: performance.now(),
      pointerId: meta.pointerId ?? null,
      keyHeld: meta.keyHeld ?? false,
    };
    activeStates.set(btn, st);
    activeButtons.add(btn);

    const tick = (now) => {
      const cur = activeStates.get(btn);
      if (!cur) return;
      if (!btn.isConnected) {
        cancelHold(btn, false);
        return;
      }
      if (cur.keyHeld && (document.activeElement !== btn || (typeof document.hasFocus === 'function' && !document.hasFocus()))) {
        cancelHold(btn, true);
        return;
      }
      const progress = Math.min(1, Math.max(0, (now - cur.startTs) / duration));
      if (fill) {
        fill.style.transform = `scaleX(${progress.toFixed(4)})`;
      }
      if (progress >= 1) {
        completeHold(btn);
        return;
      }
      cur.rafId = requestAnimationFrame(tick);
    };
    st.rafId = requestAnimationFrame(tick);
  }

  let wired = false;
  function initGlobal() {
    if (wired) return;
    wired = true;

    const closestConfirmBtn = (target) => (target instanceof Element ? target.closest('[data-hold-confirm]') : null);

    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const btn = closestConfirmBtn(e.target);
      if (!btn || btn.disabled) return;
      e.stopPropagation();
      try {
        if (typeof btn.setPointerCapture === 'function') {
          btn.setPointerCapture(e.pointerId);
        }
      } catch (_) {}
      startHold(btn, { pointerId: e.pointerId });
    });

    const cancelFromPointer = (e) => {
      const btn = closestConfirmBtn(e.target);
      if (!btn) return;
      if (activeStates.has(btn)) {
        cancelHold(btn, true);
      }
    };

    document.addEventListener('pointerup', cancelFromPointer);
    document.addEventListener('pointercancel', cancelFromPointer);
    document.addEventListener('pointerleave', cancelFromPointer, true);

    // Prevent quick single clicks from firing legacy click handlers or parent card clicks
    document.addEventListener(
      'click',
      (e) => {
        const btn = closestConfirmBtn(e.target);
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
      },
      true
    );

    // Keyboard accessibility: hold Space or Enter for 1.3s
    document.addEventListener('keydown', (e) => {
      if (e.repeat || (e.key !== ' ' && e.key !== 'Enter')) return;
      const btn = closestConfirmBtn(e.target);
      if (!btn || btn.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      startHold(btn, { keyHeld: true });
    });

    document.addEventListener('keyup', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      const btn = closestConfirmBtn(e.target);
      if (!btn) return;
      if (activeStates.has(btn)) {
        cancelHold(btn, true);
      }
    });

    document.addEventListener('focusout', (e) => {
      const btn = closestConfirmBtn(e.target);
      if (!btn) return;
      const cur = activeStates.get(btn);
      if (cur && cur.keyHeld) {
        cancelHold(btn, true);
      }
    });

    global.addEventListener('blur', () => {
      Array.from(activeButtons).forEach((btn) => cancelHold(btn, true));
    });
  }

  Motion.HoldToConfirmButton = {
    init: initGlobal,
    html,
    cancel: cancelHold,
    HOLD_DURATION_MS,
  };
})(window);
