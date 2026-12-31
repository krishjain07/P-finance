/* StackedCardDeck — 60fps Apple Wallet-style stacked card deck with physical cycle & spring expand/collapse */
(function (global) {
  'use strict';

  const Motion = (global.FinMotion = global.FinMotion || {});

  const PEEK_OFFSETS = [
    { scale: 1, y: 0, opacity: 1, z: 30 },
    { scale: 0.96, y: 10, opacity: 0.72, z: 20 },
    { scale: 0.92, y: 20, opacity: 0.45, z: 10 },
  ];
  const HIDDEN_BACK = { scale: 0.90, y: 20, opacity: 0, z: 5 };
  const EXPAND_GAP = 10;

  function slotSpec(depth) {
    if (depth < 0) return HIDDEN_BACK;
    if (depth < PEEK_OFFSETS.length) return PEEK_OFFSETS[depth];
    return HIDDEN_BACK;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function cancelAnims(el) {
    try {
      el?.getAnimations?.().forEach((a) => a.cancel());
    } catch (_) {}
  }

  function setInteractiveState(cardEl, interactive) {
    if (!cardEl) return;
    cardEl.setAttribute('aria-hidden', interactive ? 'false' : 'true');
    cardEl.style.pointerEvents = interactive ? 'auto' : 'none';
    const focusables = cardEl.querySelectorAll('button, a, input, select, [tabindex]');
    focusables.forEach((node) => {
      if (interactive) {
        if (node.dataset.prevTabindex !== undefined) {
          if (node.dataset.prevTabindex === '') node.removeAttribute('tabindex');
          else node.setAttribute('tabindex', node.dataset.prevTabindex);
          delete node.dataset.prevTabindex;
        } else {
          node.removeAttribute('tabindex');
        }
      } else {
        if (node.dataset.prevTabindex === undefined) {
          node.dataset.prevTabindex = node.getAttribute('tabindex') || '';
        }
        node.setAttribute('tabindex', '-1');
      }
    });
  }

  function create(stageEl, opts = {}) {
    if (!stageEl) return null;

    const getCards = () => Array.from(stageEl.querySelectorAll('[data-deck-card]'));
    let activeIdx = Math.max(0, Number(opts.initialIndex || 0));
    let expanded = Boolean(opts.initialExpanded);
    let ro = null;
    let roRafId = 0;
    let isDestroyed = false;
    let animSeq = 0;
    let isAnimating = false;
    let pendingResize = false;
    let lastWidth = Math.round(stageEl.getBoundingClientRect().width || 0);

    function flushPendingResize() {
      if (!pendingResize || isDestroyed || isAnimating) return;
      pendingResize = false;
      if (roRafId) cancelAnimationFrame(roRafId);
      roRafId = requestAnimationFrame(() => {
        roRafId = 0;
        if (!isDestroyed && !isAnimating) applyImmediate();
      });
    }

    function transferFocusIfNeeded(cards, targetIdx, slots) {
      const ae = document.activeElement;
      if (!ae || !stageEl.contains(ae)) return;
      const focusedCardIdx = cards.findIndex((c) => c.contains(ae));
      if (focusedCardIdx < 0 || slots[focusedCardIdx]?.interactive) return;
      const frontCard = cards[targetIdx];
      if (!frontCard) return;
      let selector = null;
      if (ae.closest('[data-deck-next]')) selector = '[data-deck-next]';
      else if (ae.closest('[data-deck-prev]')) selector = '[data-deck-prev]';
      else if (ae.closest('[data-deck-expand]')) selector = '[data-deck-expand]';
      else if (ae.closest('[data-pay-card]')) selector = '[data-pay-card]';
      else if (ae.closest('[data-bill-pay]')) selector = '[data-bill-pay]';
      setInteractiveState(frontCard, true);
      const nextTarget = selector ? frontCard.querySelector(selector) : null;
      if (nextTarget && typeof nextTarget.focus === 'function') {
        nextTarget.focus({ preventScroll: true });
      } else if (typeof stageEl.focus === 'function') {
        stageEl.focus({ preventScroll: true });
      }
    }

    function normIdx(idx, count) {
      if (count <= 0) return 0;
      return ((idx % count) + count) % count;
    }

    function measureHeights(cards) {
      return cards.map((c) => Math.max(56, Math.ceil(c.offsetHeight || 72)));
    }

    function computeLayout(cards, idx, isExp) {
      const n = cards.length;
      if (n === 0) return { stageHeight: 0, slots: [] };
      const curIdx = normIdx(idx, n);
      const heights = measureHeights(cards);

      if (!isExp) {
        const frontH = heights[curIdx] || 72;
        const peekDepth = Math.min(2, n - 1);
        const stageHeight = frontH + peekDepth * 10;
        const slots = cards.map((_, i) => {
          const depth = (i - curIdx + n) % n;
          const s = slotSpec(depth);
          return {
            index: i,
            depth,
            scale: s.scale,
            y: s.y,
            opacity: s.opacity,
            zIndex: s.z,
            interactive: depth === 0,
            showContent: depth === 0,
          };
        });
        return { stageHeight, slots };
      }

      // Expanded list: fan cleanly starting from current front card downward with no crossover
      let yCursor = 0;
      const slots = new Array(n);
      for (let depth = 0; depth < n; depth++) {
        const i = (curIdx + depth) % n;
        slots[i] = {
          index: i,
          depth,
          scale: 1,
          y: yCursor,
          opacity: 1,
          zIndex: n - depth + 10,
          interactive: true,
          showContent: true,
        };
        yCursor += heights[i] + (depth < n - 1 ? EXPAND_GAP : 0);
      }
      return { stageHeight: yCursor, slots };
    }

    function applyImmediate() {
      const cards = getCards();
      if (cards.length === 0) {
        stageEl.style.height = '0px';
        return;
      }
      activeIdx = normIdx(activeIdx, cards.length);
      if (cards.length <= 1) expanded = false;

      const { stageHeight, slots } = computeLayout(cards, activeIdx, expanded);
      transferFocusIfNeeded(cards, activeIdx, slots);
      cancelAnims(stageEl);
      stageEl.style.height = `${stageHeight}px`;

      cards.forEach((card, i) => {
        cancelAnims(card);
        const s = slots[i];
        card.classList.toggle('is-front', s.depth === 0);
        card.classList.toggle('is-expanded', expanded);
        card.style.zIndex = String(s.zIndex);
        card.style.opacity = String(s.opacity);
        card.style.transformOrigin = '50% 0%';
        card.style.transform = `translate3d(0px, ${s.y}px, 0px) scale(${s.scale})`;
        setInteractiveState(card, s.interactive);
      });

      syncExternalControls(cards.length);
    }

    function syncExternalControls(count) {
      if (typeof opts.onChange === 'function') {
        opts.onChange({ activeIndex: activeIdx, total: count, expanded });
      }
      const posEl = opts.positionEl || document.getElementById('bills-deck-pos');
      if (posEl) {
        if (count > 1) {
          posEl.textContent = `${activeIdx + 1} / ${count}`;
          posEl.classList.remove('hidden');
        } else {
          posEl.classList.add('hidden');
        }
      }
      stageEl.querySelectorAll('[data-deck-expand]').forEach((btn) => {
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        const lbl = expanded ? 'Collapse bills' : 'Expand all bills';
        btn.setAttribute('aria-label', lbl);
        btn.setAttribute('title', lbl);
        const icon = btn.querySelector('.bills-deck-chevron');
        if (icon) {
          icon.style.transform = expanded ? 'rotate(180deg)' : 'rotate(0deg)';
        }
      });
    }

    function cycle(dir) {
      const cards = getCards();
      const n = cards.length;
      if (n <= 1) return;

      const prevIdx = normIdx(activeIdx, n);
      const nextIdx = normIdx(prevIdx + (dir >= 0 ? 1 : -1), n);
      activeIdx = nextIdx;

      if (expanded) {
        // When expanded, keep list open and smoothly reorder focus to the cycled card via spring layout
        animateExpandTransition(cards, prevIdx, true, true);
        return;
      }

      if (Motion.prefersReducedMotion()) {
        const seq = ++animSeq;
        const { stageHeight, slots } = computeLayout(cards, nextIdx, false);
        stageEl.style.height = `${stageHeight}px`;
        cards.forEach((c, i) => {
          const s = slots[i];
          c.classList.toggle('is-front', s.depth === 0);
          c.style.zIndex = String(s.zIndex);
          setInteractiveState(c, s.interactive);
          const anim = Motion.safeAnimate(c, [{ opacity: Number(getComputedStyle(c).opacity) }, { opacity: s.opacity }], {
            duration: 130,
            fill: 'forwards',
          });
          c.style.transform = `translate3d(0px, ${s.y}px, 0px) scale(${s.scale})`;
          if (anim) {
            anim.onfinish = () => {
              if (animSeq === seq) {
                c.style.opacity = String(s.opacity);
                cancelAnims(c);
              }
            };
          } else {
            c.style.opacity = String(s.opacity);
          }
        });
        syncExternalControls(n);
        return;
      }

      const seq = ++animSeq;
      isAnimating = true;
      const before = computeLayout(cards, prevIdx, false);
      const after = computeLayout(cards, nextIdx, false);
      transferFocusIfNeeded(cards, nextIdx, after.slots);

      // Smooth container height adjustment
      const prevH = Math.ceil(stageEl.getBoundingClientRect().height || before.stageHeight);
      if (Math.abs(prevH - after.stageHeight) > 0.5) {
        cancelAnims(stageEl);
        const hAnim = Motion.safeAnimate(
          stageEl,
          [{ height: `${prevH}px` }, { height: `${after.stageHeight}px` }],
          { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
        );
        if (hAnim) {
          hAnim.onfinish = () => {
            if (animSeq === seq) {
              stageEl.style.height = `${after.stageHeight}px`;
              cancelAnims(stageEl);
            }
          };
        } else {
          stageEl.style.height = `${after.stageHeight}px`;
        }
      } else {
        stageEl.style.height = `${after.stageHeight}px`;
      }

      cards.forEach((card, i) => {
        cancelAnims(card);
        const b = before.slots[i];
        const a = after.slots[i];
        card.classList.toggle('is-front', a.depth === 0);
        setInteractiveState(card, a.interactive);

        const duration = 420;
        const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';
        let keyframes;

        if (dir >= 0 && i === prevIdx) {
          // Forward: old front glides up/right, drops z-index mid-flight, tucks into back slot
          card.style.zIndex = '35';
          setTimeout(() => {
            if (animSeq === seq && card.isConnected) card.style.zIndex = String(a.zIndex);
          }, 170);
          keyframes = [
            { transform: `translate3d(0px, ${b.y}px, 0px) scale(${b.scale})`, opacity: b.opacity, offset: 0 },
            { transform: `translate3d(34px, -16px, 0px) scale(0.95)`, opacity: 0.38, offset: 0.40 },
            { transform: `translate3d(12px, ${a.y + 4}px, 0px) scale(${a.scale})`, opacity: Math.max(0.2, a.opacity), offset: 0.72 },
            { transform: `translate3d(0px, ${a.y}px, 0px) scale(${a.scale})`, opacity: a.opacity, offset: 1 },
          ];
        } else if (dir < 0 && i === nextIdx) {
          // Backward: back card sweeps left & rises smoothly forward over the stack
          card.style.zIndex = String(b.zIndex);
          setTimeout(() => {
            if (animSeq === seq && card.isConnected) card.style.zIndex = '35';
          }, 130);
          keyframes = [
            { transform: `translate3d(0px, ${b.y}px, 0px) scale(${b.scale})`, opacity: b.opacity, offset: 0 },
            { transform: `translate3d(-30px, ${Math.max(4, Math.round(b.y * 0.45))}px, 0px) scale(0.95)`, opacity: 0.78, offset: 0.38 },
            { transform: `translate3d(0px, -3px, 0px) scale(1.008)`, opacity: 1, offset: 0.80 },
            { transform: `translate3d(0px, ${a.y}px, 0px) scale(${a.scale})`, opacity: a.opacity, offset: 1 },
          ];
        } else {
          // Supporting cards rising forward or stepping back smoothly
          card.style.zIndex = String(a.zIndex);
          const settleY = a.depth === 0 ? -2 : 0;
          keyframes = [
            { transform: `translate3d(0px, ${b.y}px, 0px) scale(${b.scale})`, opacity: b.opacity, offset: 0 },
            { transform: `translate3d(0px, ${a.y + settleY}px, 0px) scale(${a.scale})`, opacity: a.opacity, offset: 0.78 },
            { transform: `translate3d(0px, ${a.y}px, 0px) scale(${a.scale})`, opacity: a.opacity, offset: 1 },
          ];
        }

        const anim = Motion.safeAnimate(card, keyframes, { duration, easing, fill: 'forwards' });
        if (anim) {
          anim.onfinish = () => {
            if (animSeq === seq && card.isConnected) {
              card.style.zIndex = String(a.zIndex);
              card.style.opacity = String(a.opacity);
              card.style.transform = `translate3d(0px, ${a.y}px, 0px) scale(${a.scale})`;
              cancelAnims(card);
              isAnimating = false;
              flushPendingResize();
            }
          };
        } else {
          card.style.zIndex = String(a.zIndex);
          card.style.opacity = String(a.opacity);
          card.style.transform = `translate3d(0px, ${a.y}px, 0px) scale(${a.scale})`;
        }
      });
      if (Motion.prefersReducedMotion() || !stageEl.querySelector('[data-deck-card]')) {
        isAnimating = false;
        flushPendingResize();
      }

      syncExternalControls(n);
    }

    function animateExpandTransition(cards, fromIdx, fromExpanded, targetExpanded) {
      const n = cards.length;
      const before = computeLayout(cards, fromIdx, fromExpanded);
      const after = computeLayout(cards, activeIdx, targetExpanded);

      if (Motion.prefersReducedMotion()) {
        applyImmediate();
        return;
      }

      const seq = ++animSeq;
      isAnimating = true;
      transferFocusIfNeeded(cards, activeIdx, after.slots);
      const startH = Math.ceil(stageEl.getBoundingClientRect().height || before.stageHeight);
      const endH = after.stageHeight;
      const spring = Motion.generateSpringProgress({ stiffness: 320, damping: 28, mass: 0.9, durationSec: 0.48, steps: 28 });

      // Spring-driven container height frames
      cancelAnims(stageEl);
      const hFrames = spring.values.map((t) => ({ height: `${lerp(startH, endH, t).toFixed(2)}px` }));
      const hAnim = Motion.safeAnimate(stageEl, hFrames, { duration: spring.durationMs, easing: 'linear', fill: 'forwards' });
      if (hAnim) {
        hAnim.onfinish = () => {
          if (animSeq === seq) {
            stageEl.style.height = `${endH}px`;
            cancelAnims(stageEl);
          }
        };
      } else {
        stageEl.style.height = `${endH}px`;
      }

      cards.forEach((card, i) => {
        // Capture live computed pose BEFORE canceling active WAAPI animations
        const cs = getComputedStyle(card);
        const liveOpStr = cs.opacity;
        const liveTransformStr = cs.transform;
        cancelAnims(card);
        const curOp = Number(liveOpStr ?? 1);
        const a = after.slots[i];

        let curY = a.y;
        let curScale = a.scale;
        const m = liveTransformStr && liveTransformStr !== 'none' ? liveTransformStr.match(/matrix\(([^)]+)\)/) : null;
        if (m) {
          const parts = m[1].split(',').map(Number);
          curScale = parts[0] || 1;
          curY = parts[5] || 0;
        } else {
          const b = before.slots[i];
          curY = b ? b.y : 0;
          curScale = b ? b.scale : 1;
        }

        card.classList.toggle('is-front', a.depth === 0);
        card.classList.toggle('is-expanded', targetExpanded);
        card.style.zIndex = String(a.zIndex);
        setInteractiveState(card, a.interactive);

        const cFrames = spring.values.map((t) => ({
          transform: `translate3d(0px, ${lerp(curY, a.y, t).toFixed(2)}px, 0px) scale(${lerp(curScale, a.scale, t).toFixed(4)})`,
          opacity: Math.max(0, Math.min(1, lerp(curOp, a.opacity, Math.min(1, t * 1.15)))).toFixed(3),
        }));

        const anim = Motion.safeAnimate(card, cFrames, { duration: spring.durationMs, easing: 'linear', fill: 'forwards' });
        if (anim) {
          anim.onfinish = () => {
            if (animSeq === seq && card.isConnected) {
              card.style.opacity = String(a.opacity);
              card.style.transform = `translate3d(0px, ${a.y}px, 0px) scale(${a.scale})`;
              cancelAnims(card);
              isAnimating = false;
              flushPendingResize();
            }
          };
        } else {
          card.style.opacity = String(a.opacity);
          card.style.transform = `translate3d(0px, ${a.y}px, 0px) scale(${a.scale})`;
          isAnimating = false;
          flushPendingResize();
        }
      });

      syncExternalControls(n);
    }

    function toggleExpand() {
      const cards = getCards();
      if (cards.length <= 1) return;
      const fromIdx = activeIdx;
      const prevExpanded = expanded;
      expanded = !prevExpanded;

      const before = computeLayout(cards, fromIdx, prevExpanded);
      cards.forEach((c, i) => {
        if (!c.style.transform) {
          c.style.transform = `translate3d(0px, ${before.slots[i].y}px, 0px) scale(${before.slots[i].scale})`;
        }
      });
      animateExpandTransition(cards, fromIdx, prevExpanded, expanded);
    }

    function onClick(e) {
      const prevBtn = e.target.closest('[data-deck-prev]');
      if (prevBtn) {
        e.stopPropagation();
        cycle(-1);
        return;
      }
      const nextBtn = e.target.closest('[data-deck-next]');
      if (nextBtn) {
        e.stopPropagation();
        cycle(1);
        return;
      }
      const expBtn = e.target.closest('[data-deck-expand]');
      if (expBtn) {
        e.stopPropagation();
        toggleExpand();
      }
    }

    function onKeyDown(e) {
      if (e.target.closest('button[data-pay-card], button[data-bill-pay]')) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        cycle(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        cycle(-1);
      }
    }

    stageEl.addEventListener('click', onClick);
    stageEl.addEventListener('keydown', onKeyDown);

    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        if (isDestroyed) return;
        const nextW = Math.round(entries[0]?.contentRect?.width || stageEl.getBoundingClientRect().width || 0);
        if (nextW > 0 && Math.abs(nextW - lastWidth) > 0.5) {
          lastWidth = nextW;
          if (isAnimating) {
            pendingResize = true;
            return;
          }
          if (roRafId) cancelAnimationFrame(roRafId);
          roRafId = requestAnimationFrame(() => {
            roRafId = 0;
            if (!isDestroyed && !isAnimating) applyImmediate();
          });
        }
      });
      ro.observe(stageEl);
    }

    applyImmediate();

    return {
      cycleNext: () => cycle(1),
      cyclePrev: () => cycle(-1),
      toggleExpand,
      getState: () => ({ activeIndex: activeIdx, expanded, total: getCards().length }),
      sync: applyImmediate,
      destroy: () => {
        isDestroyed = true;
        if (roRafId) cancelAnimationFrame(roRafId);
        stageEl.removeEventListener('click', onClick);
        stageEl.removeEventListener('keydown', onKeyDown);
        if (ro) ro.disconnect();
      },
    };
  }

  Motion.StackedCardDeck = { create };
})(window);
