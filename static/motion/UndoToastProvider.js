/* UndoToastProvider + useUndoQueue — Independent 10-second reversal queue with row collapse/restore & beforeunload flush */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});
  const UNDO_WINDOW_MS = 10000;

  let rootEl = null;
  let seqCounter = 0;
  let wired = false;
  const queue = new Map(); // queueId -> entry
  const inFlight = new Map(); // queueId -> entry currently executing commitFn
  const pendingKeys = new Set(); // itemKey strings currently awaiting commit

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function ensureRoot() {
    if (rootEl && rootEl.isConnected) return rootEl;
    rootEl = document.getElementById('undo-toast-root');
    if (!rootEl) {
      rootEl = document.createElement('div');
      rootEl.id = 'undo-toast-root';
      rootEl.setAttribute('aria-live', 'polite');
      rootEl.className = 'fixed bottom-6 left-1/2 -translate-x-1/2 z-[100] flex flex-col-reverse gap-2.5 items-center pointer-events-none w-[calc(100vw-1.5rem)] max-w-md';
      document.body.appendChild(rootEl);
    }
    return rootEl;
  }

  /**
   * Smoothly animate a DOM row/card out before optimistic removal:
   * opacity 1->0, x 0->-16px, collapse height/padding/margin over ~280ms.
   */
  function animateItemExit(el) {
    return new Promise((resolve) => {
      if (!el || !el.isConnected) {
        resolve();
        return;
      }
      if (Motion.prefersReducedMotion()) {
        const anim = Motion.safeAnimate(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
        if (anim) anim.onfinish = () => resolve();
        else resolve();
        return;
      }

      const h = el.getBoundingClientRect().height;
      const isTr = el.tagName === 'TR';
      el.style.pointerEvents = 'none';

      if (isTr) {
        const anim = Motion.safeAnimate(
          el,
          [
            { opacity: 1, transform: 'translateX(0)' },
            { opacity: 0, transform: 'translateX(-16px)' },
          ],
          { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
        );
        if (anim) anim.onfinish = () => resolve();
        else resolve();
        return;
      }

      el.style.overflow = 'hidden';
      el.style.boxSizing = 'border-box';
      const anim = Motion.safeAnimate(
        el,
        [
          {
            opacity: 1,
            transform: 'translateX(0)',
            height: `${h}px`,
            marginTop: getComputedStyle(el).marginTop,
            marginBottom: getComputedStyle(el).marginBottom,
            paddingTop: getComputedStyle(el).paddingTop,
            paddingBottom: getComputedStyle(el).paddingBottom,
          },
          {
            opacity: 0,
            transform: 'translateX(-16px)',
            height: '0px',
            marginTop: '0px',
            marginBottom: '0px',
            paddingTop: '0px',
            paddingBottom: '0px',
          },
        ],
        { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
      );
      if (anim) anim.onfinish = () => {
        if (el.isConnected) {
          el.classList.add('hidden');
          el.style.overflow = '';
          el.style.pointerEvents = '';
        }
        try { anim.cancel(); } catch (_) {}
        resolve();
      };
      else setTimeout(resolve, 280);
    });
  }

  /**
   * Reverse expand/fade/slide entrance when Undo re-inserts a record at its original index.
   */
  function animateItemRestore(el) {
    if (!el || !el.isConnected) return;
    try {
      el.getAnimations?.().forEach((a) => a.cancel());
    } catch (_) {}
    el.classList.remove('hidden');
    el.style.pointerEvents = '';
    el.style.overflow = '';
    if (Motion.prefersReducedMotion()) {
      Motion.safeAnimate(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      return;
    }

    const isTr = el.tagName === 'TR';
    if (isTr) {
      Motion.safeAnimate(
        el,
        [
          { opacity: 0, transform: 'translateX(-16px)' },
          { opacity: 1, transform: 'translateX(0)' },
        ],
        { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
      return;
    }

    const cs = getComputedStyle(el);
    const naturalH = el.getBoundingClientRect().height;
    const mt = cs.marginTop;
    const mb = cs.marginBottom;
    const pt = cs.paddingTop;
    const pb = cs.paddingBottom;

    el.style.overflow = 'hidden';
    const anim = Motion.safeAnimate(
      el,
      [
        {
          opacity: 0,
          transform: 'translateX(-16px)',
          height: '0px',
          marginTop: '0px',
          marginBottom: '0px',
          paddingTop: '0px',
          paddingBottom: '0px',
        },
        {
          opacity: 1,
          transform: 'translateX(0)',
          height: `${naturalH}px`,
          marginTop: mt,
          marginBottom: mb,
          paddingTop: pt,
          paddingBottom: pb,
        },
      ],
      { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    );
    const cleanup = () => {
      if (el.isConnected) el.style.overflow = '';
    };
    if (anim) anim.onfinish = cleanup;
    else cleanup();
  }

  function removeToastNode(toastEl, immediate = false) {
    if (!toastEl || !toastEl.isConnected) return;
    if (immediate || Motion.prefersReducedMotion()) {
      toastEl.remove();
      return;
    }
    const anim = Motion.safeAnimate(
      toastEl,
      [
        { opacity: 1, transform: 'translateY(0) scale(1)' },
        { opacity: 0, transform: 'translateY(10px) scale(0.95)' },
      ],
      { duration: 180, easing: 'ease-in', fill: 'forwards' }
    );
    if (anim) anim.onfinish = () => toastEl.remove();
    else toastEl.remove();
  }

  function _collectKeys(entry) {
    const out = [];
    if (entry?.itemKey) out.push(entry.itemKey);
    if (Array.isArray(entry?.itemKeys)) {
      entry.itemKeys.forEach((k) => {
        if (k && !out.includes(k)) out.push(k);
      });
    }
    return out;
  }

  async function commitEntry(queueId) {
    const entry = queue.get(queueId);
    if (!entry) return;
    clearTimeout(entry.timerId);
    queue.delete(queueId);
    inFlight.set(queueId, entry);
    removeToastNode(entry.toastEl, false);
    try {
      await entry.commitFn?.(entry.snapshot);
      inFlight.delete(queueId);
      _collectKeys(entry).forEach((k) => pendingKeys.delete(k));
    } catch (err) {
      inFlight.delete(queueId);
      _collectKeys(entry).forEach((k) => pendingKeys.delete(k));
      try {
        await entry.onCommitError?.(err, entry.snapshot, entry.originalIndex);
      } catch (_) {}
    } finally {
      const drained = queue.size === 0 && inFlight.size === 0;
      entry.onAfterCommit?.(drained);
    }
  }

  async function undoEntry(queueId) {
    const entry = queue.get(queueId);
    if (!entry) return;
    clearTimeout(entry.timerId);
    queue.delete(queueId);
    const keys = _collectKeys(entry);
    keys.forEach((k) => pendingKeys.delete(k));
    removeToastNode(entry.toastEl, false);

    await entry.restoreFn?.(entry.snapshot, entry.originalIndex);
    if (keys.length) {
      requestAnimationFrame(() => {
        keys.forEach((k) => {
          document.querySelectorAll(`[data-undo-key="${CSS.escape(k)}"]`).forEach((restored) => {
            animateItemRestore(restored);
          });
        });
      });
    }
  }

  function enqueueDelete(opts) {
    ensureInit();
    const {
      id,
      itemKey = '',
      itemKeys = [],
      label = 'item',
      snapshot,
      originalIndex = 0,
      restoreFn,
      commitFn,
      keepaliveCommitFn,
      reapplyOnRefresh,
      onCommitError,
      onAfterCommit,
      durationMs = UNDO_WINDOW_MS,
    } = opts || {};

    const queueId = `undo_${++seqCounter}_${id ?? 'x'}`;
    if (itemKey) pendingKeys.add(itemKey);
    if (Array.isArray(itemKeys)) {
      itemKeys.forEach((k) => {
        if (k) pendingKeys.add(k);
      });
    }

    const root = ensureRoot();
    const toast = document.createElement('div');
    toast.setAttribute('role', 'status');
    toast.className = 'fl-undo-toast pointer-events-auto relative overflow-hidden w-full optical-glass-elevated glass-modal rounded-[24px] px-3.5 py-3 flex items-center justify-between gap-3 shadow-2xl border border-[var(--border-strong)]';
    toast.innerHTML = `
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="w-2 h-2 rounded-full bg-[var(--neg)] shrink-0"></span>
        <span class="text-xs sm:text-[13px] font-medium truncate">Deleted &lsquo;<span class="font-semibold">${escHtml(label)}</span>&rsquo;</span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" data-undo-action="undo" class="px-3 py-1.5 rounded-xl glass-btn-primary text-[11px] font-bold">Undo</button>
        <button type="button" data-undo-action="dismiss" aria-label="Dismiss and delete now" title="Confirm delete now"
          class="w-7 h-7 rounded-xl hover:bg-[var(--bg-row-hover)] flex items-center justify-center text-[var(--text-muted)] text-xs font-bold transition">&times;</button>
      </div>
      <div class="fl-undo-progress" aria-hidden="true"></div>
    `;

    root.appendChild(toast);

    // Enter toast motion
    if (!Motion.prefersReducedMotion()) {
      Motion.safeAnimate(
        toast,
        [
          { opacity: 0, transform: 'translateY(14px) scale(0.95)' },
          { opacity: 1, transform: 'translateY(0) scale(1)' },
        ],
        { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }

    // Independent 10s linear shrinking progress bar
    const bar = toast.querySelector('.fl-undo-progress');
    if (bar) {
      Motion.safeAnimate(
        bar,
        [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }],
        { duration: durationMs, easing: 'linear', fill: 'forwards' }
      );
    }

    toast.querySelector('[data-undo-action="undo"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      undoEntry(queueId);
    });
    toast.querySelector('[data-undo-action="dismiss"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      commitEntry(queueId);
    });

    const timerId = setTimeout(() => commitEntry(queueId), durationMs);

    queue.set(queueId, {
      queueId,
      itemKey,
      itemKeys,
      snapshot,
      originalIndex,
      restoreFn,
      commitFn,
      keepaliveCommitFn,
      reapplyOnRefresh,
      onCommitError,
      onAfterCommit,
      toastEl: toast,
      timerId,
    });

    return queueId;
  }

  function flushAllSync() {
    if (queue.size === 0) return;
    Array.from(queue.entries()).forEach(([qid, entry]) => {
      clearTimeout(entry.timerId);
      queue.delete(qid);
      _collectKeys(entry).forEach((k) => pendingKeys.delete(k));
      entry.toastEl?.remove();
      try {
        entry.keepaliveCommitFn?.(entry.snapshot);
      } catch (_) {}
    });
  }

  function resetAll() {
    Array.from(queue.entries()).forEach(([qid, entry]) => {
      clearTimeout(entry.timerId);
      queue.delete(qid);
      entry.toastEl?.remove();
    });
    pendingKeys.clear();
  }

  function ensureInit() {
    if (wired) return;
    wired = true;
    ensureRoot();
    global.addEventListener('beforeunload', flushAllSync);
    global.addEventListener('pagehide', flushAllSync);
  }

  function reserveKey(k) {
    if (k) pendingKeys.add(k);
  }

  function releaseKey(k) {
    if (k) pendingKeys.delete(k);
  }

  function getPendingEntries() {
    return [...queue.values(), ...inFlight.values()];
  }

  function updateEntry(itemKey, updater) {
    for (const entry of queue.values()) {
      if (entry.itemKey === itemKey) {
        updater?.(entry);
        return entry;
      }
    }
    return null;
  }

  function useUndoQueue() {
    ensureInit();
    return {
      enqueueDelete,
      undo: undoEntry,
      dismiss: commitEntry,
      flushAll: flushAllSync,
      resetAll,
      animateItemExit,
      animateItemRestore,
      reserveKey,
      releaseKey,
      getPendingEntries,
      updateEntry,
      hasPending: () => queue.size > 0 || inFlight.size > 0,
      isPendingKey: (k) => pendingKeys.has(k),
      getPendingCount: () => queue.size + inFlight.size,
    };
  }

  Motion.UndoToastProvider = { init: ensureInit };
  Motion.useUndoQueue = useUndoQueue;
})(window);
