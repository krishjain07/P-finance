# FinLedger — Master Design System (`MASTER.md`)

> Minimal **Deep Forest & Champagne** quiet-luxury design system following the **90 / 8 / 2 Rule** (90% clean canvas & neutral ink, 8% subtle pine surfaces & hairline separation, 2% champagne & semantic data signals) — synthesized with **ui-ux-pro-max** (WCAG AA `>= 4.5:1` contrast, tabular numerals), **apple-design** (translucent depth, fluid pointer physics, reduced-motion/transparency signals), and **impeccable** (Operate-mode restraint, zero decorative borders).

---

## 1. Core Palette & Restraint Rule (90 / 8 / 2)
- **Obsidian Forest (`#17251F`):** Dark Mode canvas; Light Mode primary text, active navigation pills, and primary buttons.
- **Warm Cream (`#F1EBDD`):** Light Mode canvas; Dark Mode primary text and active navigation pills.
- **Champagne Sand (`#D6C99A`):** Used sparingly for Dark Mode primary CTAs, focus highlights, and restrained active accents.
- **Deep Pine (`#344B3A`):** Used *only* as a subtle translucent tint (`rgba(52, 75, 58, 0.30)`) for Dark Mode frosted cards and subtle Light Mode accent strokes.
- **Olive / Moss Mid-tones (`#65745A`, `#A6A078`):** Never used as card backgrounds, sidebars, or table fills; reserved strictly for secondary chart series and subtle divider strokes.

### Semantic Financial Colors (Data Meaning Only)
| Meaning | Light Mode (`:root`) | Dark Mode (`html.dark`) |
| --- | --- | --- |
| **Inflows / Confirmed / This Cycle / Paid** | `#059669` (`#047857` text AA), tint `rgba(5, 150, 105, 0.10)` | `#10B981`, tint `rgba(16, 185, 129, 0.12)` |
| **Outflows / Potential / Deferred / Overdue / Delete Hold** | `#E11D48` (`#BE123C` text AA), tint `rgba(225, 29, 72, 0.10)` | `#F43F5E` (`#FB7185` body AA), tint `rgba(244, 63, 94, 0.12)` |
| **Warning / Holiday Adjustment / Due Soon** | `#B45309`, tint `rgba(180, 83, 9, 0.10)` | `#D6C99A` (Champagne Amber), tint `rgba(214, 201, 154, 0.12)` |

---

## 2. Exact CSS Token Mapping

### Light Mode (Airy Warm Cream & Forest Ink — `:root`)
- `--bg-canvas`: `#F1EBDD`
- `--bg-card`: `rgba(255, 253, 249, 0.78)` with `backdrop-filter: blur(18px)`
- `--bg-elevated`: `#FFFFFF` with `0 12px 32px -12px rgba(23, 37, 31, 0.12)`
- `--bg-row-hover`: `rgba(23, 37, 31, 0.04)`
- `--border-hairline`: `1px solid rgba(23, 37, 31, 0.08)`
- `--text-primary`: `#17251F`
- `--text-secondary`: `rgba(23, 37, 31, 0.74)`
- `--text-muted`: `rgba(23, 37, 31, 0.66)` *(AA `>= 4.8:1` on Warm Cream canvas & card)*
- `--pill-active-bg`: `#17251F` | `--pill-active-text`: `#F1EBDD`
- `--btn-primary-bg`: `#17251F` (hover `#263B32`) | `--btn-primary-text`: `#F1EBDD`
- `--btn-secondary-bg`: `rgba(23, 37, 31, 0.06)` | `--btn-secondary-text`: `#17251F`

### Dark Mode (Clean Obsidian Forest — `html.dark`)
- `--bg-canvas`: `#17251F` *(with a single soft, low-opacity radial glow from `#344B3A` at the top edge)*
- `--bg-card`: `rgba(52, 75, 58, 0.30)` with `backdrop-filter: blur(18px)`
- `--bg-elevated`: `rgba(34, 52, 43, 0.92)` with `backdrop-filter: blur(20px)`
- `--bg-row-hover`: `rgba(241, 235, 221, 0.05)`
- `--border-hairline`: `1px solid rgba(241, 235, 221, 0.09)`
- `--text-primary`: `#F1EBDD`
- `--text-secondary`: `rgba(241, 235, 221, 0.72)`
- `--text-muted`: `rgba(241, 235, 221, 0.58)` *(AA `>= 4.7:1` on Obsidian Forest & Pine cards)*
- `--pill-active-bg`: `#F1EBDD` | `--pill-active-text`: `#17251F`
- `--btn-primary-bg`: `#D6C99A` (hover `#F1EBDD`) | `--btn-primary-text`: `#17251F`
- `--btn-secondary-bg`: `rgba(241, 235, 221, 0.07)` | `--btn-secondary-text`: `#F1EBDD`

---

## 3. Concentric Border-Radius System (`outer = inner + padding`)
Every nested surface follows parallel concentric arcs with zero pinched corners (`rounded-2xl` inside `rounded-2xl` separated by padding is forbidden; edge-to-edge full-width children rely on parent `overflow-hidden`):
- `--radius-outer`: `28px` (`rounded-[28px]`) — Outer cards, modals & slide-over drawer (`p-4` / `16px` padding wrapping `12px` inner controls, or `p-3` / `12px` wrapping `16px` middle cards).
- `--radius-card`: `24px` (`rounded-[24px]`) — Standard containers & cards (`p-3` / `12px` wrapping `12px` inner items, or `p-2` / `8px` wrapping `16px` inner items).
- `--radius-compact`: `20px` (`rounded-[20px]`) — Compact cards, floating menus & popovers (`p-2` / `8px` wrapping `12px` inner items).
- `--radius-inner`: `16px` (`rounded-[16px]` / `rounded-2xl`) — Tight groups & nested middle cards (`p-1.5` / `6px` wrapping `10px` buttons/badges, or `p-2` / `8px` wrapping `8px` inner controls).
- `--radius-control`: `12px` (`rounded-xl`) — Form inputs, primary buttons, list items, and calendar month tiles inside `16px` (`p-4`) shells.
- `--radius-micro`: `10px` (`rounded-[10px]`) — Compact nested controls inside `16px` (`p-1.5`) tight groups.
- `--radius-pill`: `9999px` (`rounded-full`) — All segmented pill tracks (`p-1` / `p-1.5`) and their inner buttons & `ElasticTabs` gliding capsules.

---

## 4. Navigation, Cards & Widgets
- **Navigation Shell:** Slim 68px floating vertical icon rail (`lg+`), floating top pill bar (`ElasticTabs`), right-anchored leftward `ExpandableSearch`, Notifications bell (`OriginPopover`, top bar only), Privacy Blur `SquashToggle`, and Lock trigger.
- **Bank & Credit Card Tiles (`.cp-grad-*`):** Restrained deep metallic pine, espresso-bronze, charcoal-forest, and antique champagne gradients with `#F1EBDD` tabular numerals and hairline inner rims.
- **Data Visualizations (Chart.js):** Subdued pine/champagne/moss/emerald/rose series (`#344B3A` / `#D6C99A`, `#A6A078`, `#65745A`, `#059669` / `#10B981`, `#E11D48` / `#F43F5E`), hairline grids (`rgba(23,37,31,0.07)` light / `rgba(241,235,221,0.06)` dark), and `--bg-elevated` floating tooltips.

---

## 5. Strict Preservation & Motion Contract
- **Zero Functional Changes:** Database schemas, storage keys, balances, **Two-Cycle Cash Flow Waterfall**, IST scheduling/holiday logic, **Confirmed/Potential** & **This Cycle/Deferred** toggles (including active highlight + `.status-pill-inactive` blur), and Excel export stay 100% intact.
- **Global 60fps Motion Primitives (`static/motion/`):** `ExpandableSearch`, `ElasticTabs`, `SquashToggle`, `OriginPopover`, `HoldToConfirmButton` (1300ms rose sweep), `UndoToastProvider` (10s countdown queue), and `StackedCardDeck` (Dashboard *Upcoming & Due Bills* wallet-style stacked deck with 3-button cycling and spring expand/collapse) remain wired everywhere with full `@media (prefers-reduced-motion: reduce)` and `@media (prefers-reduced-transparency: reduce)` support.
