/* OriginPopover — Dynamic trigger-origin aware popover & floating menu controller */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});

  const openPopovers = new Map(); // popoverEl -> { triggerEl, seq, onClose, anim }

  function resolveOrigin(popoverEl, triggerEl, originOpt = 'auto') {
    if (originOpt && originOpt !== 'auto') return originOpt;
    if (!triggerEl || !popoverEl) return 'top right';
    const tr = triggerEl.getBoundingClientRect();
    const pr = popoverEl.getBoundingClientRect();
    const vCenter = pr.top + pr.height / 2 >= tr.top + tr.height / 2 ? 'top' : 'bottom';
    const hEdge = pr.left + pr.width / 2 >= tr.left + tr.width / 2 ? 'left' : 'right';
    return `${vCenter} ${hEdge}`;
  }

  function offsetYForOrigin(originStr) {
    return String(originStr).startsWith('bottom') ? 6 : -6;
  }

  function stopAnim(entry) {
    if (entry?.anim) {
      try {
        entry.anim.cancel();
      } catch (_) {}
      entry.anim = null;
    }
  }

  function open(popoverEl, triggerEl, opts = {}) {
    if (!popoverEl) return;

    // Close other open popovers if exclusive
    if (opts.exclusive !== false) {
      Array.from(openPopovers.keys()).forEach((otherEl) => {
        if (otherEl !== popoverEl && !otherEl.contains(popoverEl)) {
          close(otherEl, { immediate: false });
        }
      });
    }

    const prevEntry = openPopovers.get(popoverEl);
    const seq = (prevEntry?.seq || 0) + 1;
    stopAnim(prevEntry);

    popoverEl.classList.remove('hidden');
    if (triggerEl) triggerEl.setAttribute('aria-expanded', 'true');

    const resolvedOrigin = resolveOrigin(popoverEl, triggerEl, opts.origin || 'auto');
    popoverEl.style.transformOrigin = resolvedOrigin;
    const dy = offsetYForOrigin(resolvedOrigin);
    const reduced = Motion.prefersReducedMotion();

    const keyframes = reduced
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [
          { opacity: 0, transform: `scale(0.92) translateY(${dy}px)` },
          { opacity: 1, transform: 'scale(1) translateY(0)' },
        ];

    const anim = Motion.safeAnimate(popoverEl, keyframes, {
      duration: reduced ? 120 : 180,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      fill: 'forwards',
    });

    const entry = { triggerEl, seq, onClose: opts.onClose || null, anim };
    openPopovers.set(popoverEl, entry);

    if (anim) {
      anim.onfinish = () => {
        const cur = openPopovers.get(popoverEl);
        if (cur && cur.seq === seq) {
          popoverEl.style.opacity = '';
          popoverEl.style.transform = '';
          cur.anim = null;
        }
      };
    }
  }

  function close(popoverEl, opts = {}) {
    if (!popoverEl) return;
    const entry = openPopovers.get(popoverEl);
    if (!entry && popoverEl.classList.contains('hidden')) return;

    const seq = (entry?.seq || 0) + 1;
    const triggerEl = entry?.triggerEl;
    const onClose = entry?.onClose;
    stopAnim(entry);

    if (triggerEl) triggerEl.setAttribute('aria-expanded', 'false');

    const finishHide = () => {
      const cur = openPopovers.get(popoverEl);
      if (cur && cur.seq !== seq) return; // Re-opened during exit
      popoverEl.classList.add('hidden');
      popoverEl.style.opacity = '';
      popoverEl.style.transform = '';
      openPopovers.delete(popoverEl);
      onClose?.();
    };

    if (opts.immediate) {
      finishHide();
      return;
    }

    const reduced = Motion.prefersReducedMotion();
    const resolvedOrigin = popoverEl.style.transformOrigin || 'top right';
    const dy = Math.round(offsetYForOrigin(resolvedOrigin) * 0.65);

    const keyframes = reduced
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [
          { opacity: 1, transform: 'scale(1) translateY(0)' },
          { opacity: 0, transform: `scale(0.94) translateY(${dy}px)` },
        ];

    const anim = Motion.safeAnimate(popoverEl, keyframes, {
      duration: reduced ? 100 : 140,
      easing: 'ease-in',
      fill: 'forwards',
    });

    openPopovers.set(popoverEl, { triggerEl, seq, onClose: null, anim });
    if (anim) {
      anim.onfinish = finishHide;
    } else {
      finishHide();
    }
  }

  function isOpen(popoverEl) {
    return Boolean(popoverEl && !popoverEl.classList.contains('hidden'));
  }

  function toggle(popoverEl, triggerEl, opts = {}) {
    if (!popoverEl) return false;
    const cur = openPopovers.get(popoverEl);
    const opening = popoverEl.classList.contains('hidden') || Boolean(cur && cur.triggerEl !== triggerEl && opts.allowTriggerSwap);
    if (opening) {
      open(popoverEl, triggerEl, opts);
      return true;
    }
    close(popoverEl);
    return false;
  }

  function closeAll() {
    Array.from(openPopovers.keys()).forEach((el) => close(el));
  }

  // Shared Dynamic Floating Action Menu (#fl-floating-menu-popover) for card overflows / sort dropdowns
  let floatingEl = null;
  let floatingTrigger = null;

  function ensureFloatingEl() {
    if (floatingEl && floatingEl.isConnected) return floatingEl;
    floatingEl = document.getElementById('fl-floating-menu-popover');
    if (!floatingEl) {
      floatingEl = document.createElement('div');
      floatingEl.id = 'fl-floating-menu-popover';
      floatingEl.setAttribute('role', 'menu');
      floatingEl.className = 'hidden fixed z-[90] min-w-[200px] max-w-[270px] glass-modal p-1.5 space-y-0.5 text-xs shadow-2xl';
      document.body.appendChild(floatingEl);
    }
    return floatingEl;
  }

  function openMenu(triggerEl, items = [], opts = {}) {
    if (!triggerEl) return;
    const el = ensureFloatingEl();

    if (!el.classList.contains('hidden') && floatingTrigger === triggerEl) {
      close(el);
      floatingTrigger = null;
      return;
    }

    el.innerHTML = items
      .map((item, idx) => {
        if (item.divider) {
          return `<div class="my-1 border-t border-slate-900/[0.08] dark:border-white/[0.08]"></div>`;
        }
        const activeCls = item.active
          ? 'bg-sky-500/15 text-sky-700 dark:text-[#38BDF8] font-semibold'
          : item.danger
          ? 'text-rose-600 dark:text-[#FB7185] hover:bg-rose-500/12'
          : 'text-slate-700 dark:text-[#E2E8F0] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08]';
        return `
          <button type="button" role="menuitem" data-fl-menu-idx="${idx}" ${item.disabled ? 'disabled' : ''}
            class="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left transition ${activeCls} disabled:opacity-40">
            <span class="truncate font-medium">${item.labelHtml || ''}</span>
            ${item.active ? '<span class="text-[11px] font-bold">✓</span>' : item.hint ? `<span class="text-[10px] opacity-65 shrink-0">${item.hint}</span>` : ''}
          </button>`;
      })
      .join('');

    // Temporarily display invisibly to position accurately next to trigger
    el.style.visibility = 'hidden';
    el.classList.remove('hidden');
    const tr = triggerEl.getBoundingClientRect();
    const mw = el.offsetWidth || 210;
    const mh = el.offsetHeight || 160;
    const alignRight = opts.align === 'left' ? false : tr.right - mw >= 8 || tr.left + mw > window.innerWidth - 8;
    const left = alignRight
      ? Math.max(8, Math.min(window.innerWidth - mw - 8, tr.right - mw))
      : Math.max(8, Math.min(window.innerWidth - mw - 8, tr.left));
    const openUpward = tr.bottom + mh + 12 > window.innerHeight && tr.top - mh - 8 > 8;
    const top = openUpward ? tr.top - mh - 6 : tr.bottom + 6;
    const resolvedOrigin = `${openUpward ? 'bottom' : 'top'} ${alignRight ? 'right' : 'left'}`;

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.visibility = '';
    el.classList.add('hidden');

    floatingTrigger = triggerEl;
    el.onclick = (ev) => {
      ev.stopPropagation();
      const btn = ev.target.closest('[data-fl-menu-idx]');
      if (!btn || btn.disabled) return;
      const item = items[Number(btn.dataset.flMenuIdx)];
      close(el);
      floatingTrigger = null;
      item?.onClick?.();
    };

    open(el, triggerEl, {
      origin: resolvedOrigin,
      onClose: () => {
        if (floatingTrigger === triggerEl) floatingTrigger = null;
        opts.onClose?.();
      },
    });
  }

  let wired = false;
  function initGlobal() {
    if (wired) return;
    wired = true;

    document.addEventListener('pointerdown', (e) => {
      if (openPopovers.size === 0) return;
      Array.from(openPopovers.entries()).forEach(([popEl, entry]) => {
        if (popEl.contains(e.target)) return;
        if (entry.triggerEl && entry.triggerEl.contains(e.target)) return;
        close(popEl);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && openPopovers.size > 0) {
        closeAll();
      }
    });
  }

  Motion.OriginPopover = {
    init: initGlobal,
    open,
    close,
    toggle,
    isOpen,
    closeAll,
    openMenu,
  };
})(window);
