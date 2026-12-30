/* ElasticTabs — Leading/Trailing edge elastic pill glide with ResizeObserver & keyboard arrow nav */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});
  const instances = new WeakMap();
  const registry = new Set();

  function mount(containerEl, opts = {}) {
    if (!containerEl) return null;

    if (instances.has(containerEl)) {
      const existing = instances.get(containerEl);
      existing.updateOptions(opts);
      existing.sync(true);
      return existing;
    }

    let options = { ...opts };
    const pill = document.createElement('span');
    pill.className = `fl-elastic-pill ${options.pillClass || 'fl-elastic-pill-neutral'}`;
    pill.setAttribute('aria-hidden', 'true');
    containerEl.style.position = 'relative';
    containerEl.setAttribute('role', 'tablist');
    containerEl.prepend(pill);

    let prevIndex = -1;
    let rafId = 0;

    function getTabs() {
      const sel = options.selector || 'button[data-nav], button[data-qa-tab], button[data-an-timeframe], button[data-an-subtab], button[data-bills-subtab], button[data-drawer-tab], button[data-people-view], button[data-inv-tab]';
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

    function sync(instant = false) {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const tabs = getTabs();
        if (!tabs.length || containerEl.offsetParent === null) {
          pill.style.opacity = '0';
          return;
        }

        const activeIdx = detectActiveIndex(tabs);
        applyAccessibility(tabs, activeIdx);

        if (activeIdx < 0 || !tabs[activeIdx]) {
          pill.style.opacity = '0';
          return;
        }

        const targetBtn = tabs[activeIdx];
        const totalW = Math.max(containerEl.scrollWidth, containerEl.clientWidth);
        const left = targetBtn.offsetLeft;
        const right = Math.max(0, totalW - (targetBtn.offsetLeft + targetBtn.offsetWidth));
        const top = targetBtn.offsetTop;
        const height = targetBtn.offsetHeight;

        if (targetBtn.offsetWidth === 0 || height === 0) {
          pill.style.opacity = '0';
          return;
        }

        const reduced = Motion.prefersReducedMotion();
        const shouldSnap = instant || prevIndex === -1 || prevIndex === activeIdx;

        if (shouldSnap || reduced) {
          pill.style.transition = reduced ? 'opacity 140ms ease' : 'none';
        } else if (activeIdx > prevIndex) {
          // Moving RIGHT: right edge moves fast (0ms delay), left edge trails slowly (40ms delay)
          pill.style.transition = [
            'right 0.22s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
            'left 0.38s cubic-bezier(0.22, 1, 0.36, 1) 40ms',
            'top 0.22s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
            'height 0.22s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
            'opacity 0.14s ease 0ms',
          ].join(', ');
        } else {
          // Moving LEFT: left edge moves fast (0ms delay), right edge trails slowly (40ms delay)
          pill.style.transition = [
            'left 0.22s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
            'right 0.38s cubic-bezier(0.22, 1, 0.36, 1) 40ms',
            'top 0.22s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
            'height 0.22s cubic-bezier(0.22, 1, 0.36, 1) 0ms',
            'opacity 0.14s ease 0ms',
          ].join(', ');
        }

        // Apply layout offsets on next paint frame if transitioning from un-positioned state
        pill.style.left = `${left}px`;
        pill.style.right = `${right}px`;
        pill.style.top = `${top}px`;
        pill.style.height = `${height}px`;
        pill.style.opacity = '1';

        prevIndex = activeIdx;
      });
    }

    function onKeyDown(e) {
      const btn = e.target.closest('[role="tab"]');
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
      ro = new ResizeObserver(() => sync(true));
      ro.observe(containerEl);
    }
    const onWinResize = () => sync(true);
    window.addEventListener('resize', onWinResize, { passive: true });

    const apiObj = {
      sync,
      updateOptions(nextOpts) {
        options = { ...options, ...nextOpts };
        if (options.pillClass) {
          pill.className = `fl-elastic-pill ${options.pillClass}`;
        }
      },
      destroy() {
        if (rafId) cancelAnimationFrame(rafId);
        containerEl.removeEventListener('keydown', onKeyDown);
        ro?.disconnect();
        window.removeEventListener('resize', onWinResize);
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
    registry.forEach((inst) => inst.sync(instant));
  }

  Motion.ElasticTabs = { mount, syncAll };
})(window);
