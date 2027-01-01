/* ElasticTabs — Scoped leading/trailing edge elastic pill glide with ResizeObserver, MutationObserver, font-ready & keyboard nav */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});
  const instances = new WeakMap();
  const registry = new Set();
  let instanceSeq = 0;

  const DEFAULT_SELECTOR = [
    'button[data-nav]',
    'button[data-qa-tab]',
    'button[data-people-view]',
    'button[data-inv-tab]',
    'button[data-res-filter]',
    'button[data-an-timeframe]',
    'button[data-an-subtab]',
    'button[data-an-rhythm]',
    'button[data-bills-subtab]',
    'button[data-bills-hist-filter]',
    'button[data-hist-quick-action]',
    'button[data-notif-filter]',
    'button[data-theme-val]',
    'button[data-split-mode]',
    'button[data-drawer-tab]',
    'button#rem-mode-wallet-btn',
    'button#rem-mode-iso-btn',
  ].join(', ');

  function mount(containerEl, opts = {}) {
    if (!containerEl) return null;

    if (instances.has(containerEl)) {
      const existing = instances.get(containerEl);
      existing.updateOptions(opts);
      existing.sync(true);
      return existing;
    }

    const uid = `fl_tabs_${++instanceSeq}`;
    let options = { ...opts };

    const pill = document.createElement('span');
    pill.className = `fl-elastic-pill ${options.pillClass || 'fl-elastic-pill-accent'}`;
    pill.setAttribute('aria-hidden', 'true');
    pill.style.opacity = '0';
    pill.style.left = '0px';
    pill.style.top = '0px';
    pill.style.width = '0px';
    pill.style.height = '0px';

    if (getComputedStyle(containerEl).position === 'static') {
      containerEl.style.position = 'relative';
    }
    containerEl.setAttribute('role', 'tablist');
    containerEl.dataset.elasticId = uid;
    containerEl.dataset.elasticReady = '1';
    containerEl.prepend(pill);

    let prevIndex = -1;
    let hasMeasured = false;
    let wasHidden = containerEl.offsetParent === null;
    let isTransitioning = false;
    let trailingProp = '';
    let transitionTimer = 0;
    let rafId = 0;
    let roRaf = 0;
    let moRaf = 0;
    let isDestroyed = false;

    function getTabs() {
      const sel = options.selector || DEFAULT_SELECTOR;
      return Array.from(containerEl.querySelectorAll(sel));
    }

    function detectActiveIndex(tabs) {
      if (typeof options.getActiveIndex === 'function') {
        return options.getActiveIndex(tabs);
      }
      if (typeof options.isActive === 'function') {
        return tabs.findIndex((b) => options.isActive(b));
      }
      return tabs.findIndex((b) => b.getAttribute('aria-selected') === 'true');
    }

    function applyAccessibility(tabs, activeIdx) {
      tabs.forEach((btn, idx) => {
        const active = idx === activeIdx;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.tabIndex = active || (activeIdx === -1 && idx === 0) ? 0 : -1;
        btn.classList.add('fl-elastic-tab-btn');
      });
    }

    function measureGeometry(targetBtn) {
      const width = targetBtn.offsetWidth;
      const height = targetBtn.offsetHeight;
      if (containerEl.clientWidth <= 0 || width <= 0 || height <= 0) return null;

      let left = 0;
      let top = 0;
      let cur = targetBtn;
      while (cur && cur !== containerEl && containerEl.contains(cur)) {
        left += cur.offsetLeft + (cur === targetBtn ? 0 : cur.clientLeft);
        top += cur.offsetTop + (cur === targetBtn ? 0 : cur.clientTop);
        cur = cur.offsetParent;
      }

      if (cur !== containerEl) {
        const contRect = containerEl.getBoundingClientRect();
        const btnRect = targetBtn.getBoundingClientRect();
        if (contRect.width <= 0 || btnRect.width <= 0 || btnRect.height <= 0) return null;
        left = btnRect.left - contRect.left - containerEl.clientLeft + containerEl.scrollLeft;
        top = btnRect.top - contRect.top - containerEl.clientTop + containerEl.scrollTop;
      }

      const right = containerEl.clientWidth - (left + width);
      const radius = getComputedStyle(targetBtn).borderRadius;

      return { left, right, top, height, width, radius };
    }

    function sync(instant = false) {
      if (isDestroyed) return;
      if (!containerEl.isConnected) {
        apiObj.destroy();
        return;
      }
      const tabs = getTabs();
      if (!tabs.length) {
        hasMeasured = false;
        pill.style.opacity = '0';
        return;
      }

      const activeIdx = detectActiveIndex(tabs);
      // Apply aria-selected synchronously so CSS transparent background rules take effect on the exact same click frame
      applyAccessibility(tabs, activeIdx);

      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (isDestroyed) return;

        const curTabs = getTabs();
        if (!curTabs.length || containerEl.offsetParent === null) {
          wasHidden = true;
          hasMeasured = false;
          pill.style.opacity = '0';
          return;
        }

        const curIdx = detectActiveIndex(curTabs);
        applyAccessibility(curTabs, curIdx);

        if (curIdx < 0 || !curTabs[curIdx]) {
          hasMeasured = false;
          pill.style.opacity = '0';
          return;
        }

        const targetBtn = curTabs[curIdx];
        const geom = measureGeometry(targetBtn);
        if (!geom) {
          hasMeasured = false;
          pill.style.opacity = '0';
          return;
        }

        const reduced = Motion.prefersReducedMotion();
        const shouldSnap = instant || !hasMeasured || wasHidden || prevIndex === -1 || prevIndex === curIdx;
        wasHidden = false;

        if (geom.radius && geom.radius !== '0px') {
          pill.style.borderRadius = geom.radius;
        }
        // Clear initial width:0px constraint so left+right cleanly size the capsule
        pill.style.width = '';

        if (shouldSnap || reduced) {
          if (transitionTimer) {
            clearTimeout(transitionTimer);
            transitionTimer = 0;
          }
          isTransitioning = false;
          pill.style.transition = reduced ? 'opacity 140ms ease' : 'none';
        } else {
          // Force a style flush if pill was just revealed before animating
          if (pill.style.opacity === '0') {
            void pill.offsetWidth;
          }
          if (curIdx > prevIndex) {
            // Moving RIGHT: right edge leads fast (200ms, 0ms delay), left edge trails (360ms, 40ms delay)
            trailingProp = 'left';
            pill.style.transition = [
              'right 0.20s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
              'left 0.36s cubic-bezier(0.22, 1, 0.36, 1) 40ms',
              'top 0.24s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
              'height 0.20s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
              'opacity 0.14s ease 0ms',
            ].join(', ');
          } else {
            // Moving LEFT: left edge leads fast (200ms, 0ms delay), right edge trails (360ms, 40ms delay)
            trailingProp = 'right';
            pill.style.transition = [
              'left 0.20s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
              'right 0.36s cubic-bezier(0.22, 1, 0.36, 1) 40ms',
              'top 0.24s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
              'height 0.20s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
              'opacity 0.14s ease 0ms',
            ].join(', ');
          }
          isTransitioning = true;
          if (transitionTimer) clearTimeout(transitionTimer);
          transitionTimer = setTimeout(() => {
            transitionTimer = 0;
            isTransitioning = false;
          }, 420);
        }

        pill.style.left = `${geom.left.toFixed(2)}px`;
        pill.style.right = `${geom.right.toFixed(2)}px`;
        pill.style.top = `${geom.top.toFixed(2)}px`;
        pill.style.height = `${geom.height.toFixed(2)}px`;
        pill.style.opacity = '1';

        hasMeasured = true;
        prevIndex = curIdx;

        // Keep horizontal scrollable tabs visible without hijacking page scroll
        if (!shouldSnap && containerEl.scrollWidth > containerEl.clientWidth + 2) {
          try {
            targetBtn.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest', inline: 'nearest' });
          } catch (_) {}
        }
      });
    }

    function onTransitionEnd(e) {
      if (e.target === pill && (!trailingProp || e.propertyName === trailingProp)) {
        isTransitioning = false;
        trailingProp = '';
        if (transitionTimer) {
          clearTimeout(transitionTimer);
          transitionTimer = 0;
        }
      }
    }
    pill.addEventListener('transitionend', onTransitionEnd);

    function onKeyDown(e) {
      const btn = e.target instanceof Element ? e.target.closest('[role="tab"]') : null;
      if (!btn || !containerEl.contains(btn)) return;
      const tabs = getTabs();
      const idx = tabs.indexOf(btn);
      if (idx === -1) return;

      let nextIdx = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        nextIdx = (idx + 1) % tabs.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        nextIdx = (idx - 1 + tabs.length) % tabs.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = tabs.length - 1;
      }
      if (nextIdx >= 0 && tabs[nextIdx]) {
        e.preventDefault();
        tabs[nextIdx].focus();
        tabs[nextIdx].click();
      }
    }
    containerEl.addEventListener('keydown', onKeyDown);

    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => {
        if (!isDestroyed && !isTransitioning && !roRaf) {
          roRaf = requestAnimationFrame(() => {
            roRaf = 0;
            if (!isDestroyed && !isTransitioning) sync(true);
          });
        }
      });
      ro.observe(containerEl);
    }

    let mo = null;
    if (typeof MutationObserver === 'function') {
      mo = new MutationObserver((mutations) => {
        if (isDestroyed || isTransitioning || moRaf) return;
        const relevant = mutations.some((m) => m.target !== pill && !pill.contains(m.target));
        if (relevant) {
          moRaf = requestAnimationFrame(() => {
            moRaf = 0;
            if (!isDestroyed && !isTransitioning) sync(true);
          });
        }
      });
      mo.observe(containerEl, { childList: true, subtree: true, characterData: true });
    }

    const onWinResize = () => {
      if (!isDestroyed) sync(true);
    };
    window.addEventListener('resize', onWinResize, { passive: true });

    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      document.fonts.ready.then(() => {
        if (!isDestroyed && containerEl.offsetParent !== null) sync(true);
      });
    }

    const apiObj = {
      sync,
      updateOptions(nextOpts) {
        options = { ...options, ...nextOpts };
        if (options.pillClass) {
          pill.className = `fl-elastic-pill ${options.pillClass}`;
        }
      },
      destroy() {
        isDestroyed = true;
        if (rafId) cancelAnimationFrame(rafId);
        if (roRaf) cancelAnimationFrame(roRaf);
        if (moRaf) cancelAnimationFrame(moRaf);
        if (transitionTimer) clearTimeout(transitionTimer);
        containerEl.removeEventListener('keydown', onKeyDown);
        pill.removeEventListener('transitionend', onTransitionEnd);
        ro?.disconnect();
        mo?.disconnect();
        window.removeEventListener('resize', onWinResize);
        delete containerEl.dataset.elasticId;
        delete containerEl.dataset.elasticReady;
        pill.remove();
        instances.delete(containerEl);
        registry.delete(apiObj);
      },
    };

    instances.set(containerEl, apiObj);
    registry.add(apiObj);
    sync(true);
    return apiObj;
  }

  function syncAll(instant = false) {
    Array.from(registry).forEach((inst) => inst.sync(instant));
  }

  Motion.ElasticTabs = { mount, syncAll };
})(window);
