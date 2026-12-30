# FinLedger — Master Design System (`MASTER.md`)

> Synthesized from **ui-ux-pro-max** (Swiss-grade fintech color, typography, WCAG AA+ contrast, tabular numbers), **apple-design** (translucent material depth, pointer-down press physics, optical tracking, reduced-motion/transparency signals), and **impeccable** (Operate-mode restraint, zero heavy nested boxes, unified button vocabulary) — styled directly after the **CreditPros** Frosted Glass & Gradient Card aesthetic.

---

## 1. Product Mode & Dual Material Worlds
- **Mode:** **Operate** — serene, desktop-first personal finance workspace combining airy frosted surfaces with rich multi-tone gradient account cards and visual range/dot/timeline widgets.
- **Light — Warm Frosted Porcelain:**
  - Base viewport canvas: `#F4F2EE` (warm alabaster porcelain) with soft sage, peach, and cream radial atmospheric mesh (`#ambient-canvas`).
  - Frosted glass surfaces: `rgba(255, 255, 255, 0.76)` with `backdrop-filter: blur(22px) saturate(160%)`, hairline `1px solid rgba(15, 23, 42, 0.065)` borders, generous `24px` (`rounded-3xl`) radii.
  - High-contrast active pills: `#0F172A` solid pill fill with `#FFFFFF` crisp text.
- **Dark — Obsidian & Olive-Emerald Glass** *(default)*:
  - Base viewport canvas: `#080B12` (deep obsidian) with ambient olive-emerald, sapphire, and warm bronze radial glows.
  - Frosted obsidian surfaces: `linear-gradient(180deg, rgba(20, 28, 44, 0.72), rgba(11, 16, 28, 0.68))` with `backdrop-filter: blur(22px) saturate(165%)`, `1px solid rgba(255, 255, 255, 0.10)` hairline specular borders, `24px` (`rounded-3xl`) radii.
  - High-contrast active pills: `#F8FAFC` crisp pill fill with `#0B1220` dark text (or translucent sky/emerald pill accents on secondary tabs).

---

## 2. Navigation Shell (CreditPros Rhythm)
1. **Slim Vertical Icon Rail (Desktop `lg+`, `64px` floating pill rail):**
   - Pinned far left with top brand emblem, tooltip-labeled icon buttons for all 8 routes (`Dashboard`, `Analytics`, `People & Dues`, `Investments`, `Reserves`, `Bills & Dues`, `Transactions`, `Settings`), and bottom utility icons (Export Excel, Theme toggle, User Avatar, Lock).
   - **Notifications remain exclusively in the top bar** (never duplicated in the rail or nav pills).
2. **Floating Top Pill Navigation Bar:**
   - Centered/left frosted capsule holding horizontal text pills with solid high-contrast active pill state.
   - Right cluster: Pill **Quick Search** (`#header-quick-search`), **Notifications Bell + badge** (`#header-notif-btn`) + anchored popover, **Privacy Blur** toggle, and **Lock** button.
3. **Mobile Bottom Bar:** Compact 8-icon navigation strip preserved below `md`.

---

## 3. Hero Gradient Account Cards & Slide-Over Detail Drawer
- **Gradient Wallet & Card Tiles:**
  - Deep Olive-Emerald (`ICICI` / primary bank): `#273D16 → #5F7D2F → #354719`
  - Warm Amber-Bronze (`SBI` / secondary): `#5E3122 → #9E6349 → #735035`
  - Cool Slate-Blue (`SBM` / tertiary): `#1E293B → #3B5475 → #243347`
  - Charcoal Gold (`Cash` / extra): `#433417 → #8B6E33 → #56451D`
  - Olive-Bronze Blend (**Axis Bank Credit Card**): `#3B2822 → #7C513D → #445328`
  - Each card features `rounded-3xl`, crisp white `tabular-nums` figures, diagonal `↗` circular open button, and vertical tick-bar motif.
- **Frosted Slide-Over Detail Drawer (`#account-detail-drawer`):**
  - Opens smoothly on clicking any account/credit card.
  - Features gradient hero header, `Paid / Remaining` dual-capsule progress bar, subtle SVG sparkline, and `Details` / `Timeline` / `Updates` sub-tabs.

---

## 4. Visual Data Widgets
- **Segmented Range Gauge:** 3-segment Rose (`#F43F5E`) → Amber (`#F59E0B`) → Emerald (`#10B981`) capsule bar with subtle scatter dots, vertical pin line, and top pointer triangle (`▼`) for Credit Utilization Ratio and Spend Capacity coverage.
- **On-Time Payments Dot Tracker:** Compact filled/hollow circular dot matrix paired with bold `X/Y` counter for active recurring bills & auto-pay cycles.
- **12-Month Checkmark Timeline Grid:** Clean `Jan`–`Dec` grid displaying lime-emerald (`#C4F135` / `#10B981`) circular `✓` badges for paid/active cycles and muted `×` badges for pending/missed cycles.

---

## 5. Typography & Preservation Rules
- **Font Family:** `IBM Plex Sans`, `-apple-system`, `BlinkMacSystemFont`, `SF Pro Text`, `Segoe UI`, sans-serif.
- **Numeric Precision:** `font-variant-numeric: tabular-nums lining-nums` on every ₹ figure, date, percentage, and table cell.
- **Preservation:** 100% presentation layer only — zero database schema edits, zero API/storage changes, zero math or Two-Cycle Waterfall formula alterations. All **Confirmed/Potential** receivable and **This Cycle/Deferred** payable toggles and blur animations stay intact.

---

## 6. Global 60fps Tactile Motion System (`static/motion/`)
- **`ExpandableSearch` (`static/motion/ExpandableSearch.js`):** Right-anchored 46px circular search trigger expanding leftward (`284px`, `0.28s cubic-bezier(0.22, 1, 0.36, 1)`) without shifting right-side controls; `Escape` or empty blur collapses cleanly.
- **`ElasticTabs` (`static/motion/ElasticTabs.js`):** `ResizeObserver`-tracked active pill with asymmetric leading/trailing edge glide (`0.22s / 0ms` leading edge, `0.38s / 40ms` trailing edge, `cubic-bezier(0.22, 1, 0.36, 1)`) across all 8 tablists plus Left/Right/Home/End keyboard navigation.
- **`SquashToggle` (`static/motion/SquashToggle.js`):** Instant `pointerdown` squash (`scaleX(1.06) scaleY(0.92)` pills, `scale(0.93)` icon buttons) and damped harmonic spring release (`stiffness: 420, damping: 22, mass: 0.7`) preserving semantic colors and blur states.
- **`OriginPopover` (`static/motion/OriginPopover.js`):** Trigger-origin aware (`transform-origin` auto/explicit) `180ms` enter / `140ms` exit WAAPI popovers & menus with Escape and outside-pointer dismissal.
- **`HoldToConfirmButton` (`static/motion/HoldToConfirmButton.js`):** `1300ms` rAF linear left-to-right progress guard on every delete/clear/reset action (zero accidental single-click deletes, mouse + touch + keyboard hold).
- **`UndoToastProvider` + `useUndoQueue` (`static/motion/UndoToastProvider.js`):** Independent `10000ms` per-item floating undo queue with smooth row exit/restore animations, multi-delete stacking, exact index/rupee restoration, and `beforeunload` `keepalive` commit flush.
- **Accessibility:** Full `@media (prefers-reduced-motion: reduce)` downgrade to non-vestibular opacity fades while keeping Hold-to-Confirm and 10s Undo operational.
