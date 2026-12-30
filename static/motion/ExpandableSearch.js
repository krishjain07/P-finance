/* ExpandableSearch — Right-anchored circular icon that expands leftward without shifting neighbors */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});

  function initExpandableSearch(config) {
    const {
      wrap,
      shell,
      triggerBtn,
      input,
      clearBtn,
      onQueryChange,
      onSubmit,
      expandedWidth = 280,
      collapsedWidth = 46,
    } = config || {};

    if (!wrap || !shell || !triggerBtn || !input) {
      return { open() {}, close() {}, destroy() {}, isExpanded: () => false };
    }

    let expanded = false;
    let disposed = false;

    function syncClearBtn() {
      if (!clearBtn) return;
      const hasVal = input.value.length > 0;
      clearBtn.classList.toggle('hidden', !(expanded && hasVal));
    }

    function applyExpandedVisuals(nextExpanded) {
      expanded = nextExpanded;
      const reduced = Motion.prefersReducedMotion();
      shell.style.transitionDuration = reduced ? '140ms' : '280ms';
      shell.style.transitionTimingFunction = 'cubic-bezier(0.22, 1, 0.36, 1)';

      if (expanded) {
        const vwSafe = Math.max(200, Math.min(expandedWidth, window.innerWidth - 190));
        shell.style.width = `${vwSafe}px`;
        shell.classList.add('fl-search-expanded');
        wrap.setAttribute('data-expanded', 'true');
        triggerBtn.setAttribute('aria-expanded', 'true');
        input.tabIndex = 0;
        input.setAttribute('aria-hidden', 'false');
      } else {
        shell.style.width = `${collapsedWidth}px`;
        shell.classList.remove('fl-search-expanded');
        wrap.setAttribute('data-expanded', 'false');
        triggerBtn.setAttribute('aria-expanded', 'false');
        input.tabIndex = -1;
        input.setAttribute('aria-hidden', 'true');
      }
      syncClearBtn();
    }

    function open() {
      if (disposed) return;
      if (!expanded) applyExpandedVisuals(true);
      requestAnimationFrame(() => {
        if (!disposed) {
          input.focus();
          try {
            const len = input.value.length;
            input.setSelectionRange(len, len);
          } catch (_) {}
        }
      });
    }

    function close(force = false) {
      if (disposed || !expanded) return;
      if (!force && input.value.trim() !== '') {
        syncClearBtn();
        return;
      }
      applyExpandedVisuals(false);
    }

    function onTriggerClick(e) {
      e.stopPropagation();
      if (!expanded) {
        open();
        return;
      }
      if (input.value.trim() === '') {
        input.blur();
        close(true);
      } else {
        onSubmit?.(input.value.trim());
      }
    }

    function onInput() {
      syncClearBtn();
      onQueryChange?.(input.value);
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        input.blur();
        close(true);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        onSubmit?.(input.value.trim());
      }
    }

    function onBlur() {
      setTimeout(() => {
        if (disposed) return;
        if (!wrap.contains(document.activeElement)) {
          close(false);
        }
      }, 20);
    }

    function onClearPointerDown(e) {
      // Prevent blur collapse when tapping clear button
      e.preventDefault();
    }

    function onClearClick(e) {
      e.stopPropagation();
      input.value = '';
      syncClearBtn();
      onQueryChange?.('');
      input.focus();
    }

    function onDocPointerDown(e) {
      if (expanded && !wrap.contains(e.target)) {
        close(false);
      }
    }

    function onResize() {
      if (expanded) applyExpandedVisuals(true);
    }

    triggerBtn.addEventListener('click', onTriggerClick);
    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('blur', onBlur);
    clearBtn?.addEventListener('pointerdown', onClearPointerDown);
    clearBtn?.addEventListener('click', onClearClick);
    document.addEventListener('pointerdown', onDocPointerDown);
    window.addEventListener('resize', onResize, { passive: true });

    // Initialize collapsed (or keep expanded if restored value exists)
    applyExpandedVisuals(input.value.trim().length > 0);

    return {
      open,
      close,
      isExpanded: () => expanded,
      sync: () => applyExpandedVisuals(input.value.trim().length > 0 || expanded),
      destroy() {
        disposed = true;
        triggerBtn.removeEventListener('click', onTriggerClick);
        input.removeEventListener('input', onInput);
        input.removeEventListener('keydown', onKeyDown);
        input.removeEventListener('blur', onBlur);
        clearBtn?.removeEventListener('pointerdown', onClearPointerDown);
        clearBtn?.removeEventListener('click', onClearClick);
        document.removeEventListener('pointerdown', onDocPointerDown);
        window.removeEventListener('resize', onResize);
      },
    };
  }

  Motion.ExpandableSearch = { init: initExpandableSearch };
})(window);
