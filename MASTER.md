# FinLedger — Master Design System (`MASTER.md`)

> Real ray-traced **Optical Liquid Glass** quiet-luxury design system pairing a singleton WebGL2 SDF refraction engine ([OpticalGlass.js](file:///e:/Projects/Personal%20finance%20app/static/glass/OpticalGlass.js)) with the **90 / 8 / 2 Deep Forest & Champagne** palette and automatic CSS frosted fallback.

---

## 1. Core Palette & Restraint Rule (90 / 8 / 2)
- **Obsidian Forest (`#17251F`):** Dark Mode canvas; Light Mode primary text, active navigation pills, and primary buttons.
- **Warm Cream (`#F1EBDD`):** Light Mode canvas; Dark Mode primary text and active navigation pills.
- **Champagne Sand (`#D6C99A`):** Used sparingly for Dark Mode primary CTAs, beveled edge warmth, focus highlights, and restrained active accents.
- **Deep Pine (`#344B3A`):** Used as a subtle optical surface tint (`rgba(52, 75, 58, 0.28)`) for Dark Mode refracted cards and gentle atmospheric backdrop depth.
- **Olive / Moss Mid-tones (`#65745A`, `#A6A078`):** Reserved strictly for secondary chart series and subtle divider strokes.

### Semantic Financial Colors (Data Meaning Only)
| Meaning | Light Mode (`:root`) | Dark Mode (`html.dark`) |
| --- | --- | --- |
| **Inflows / Confirmed / This Cycle / Paid** | `#059669` (`#047857` text AA), tint `rgba(5, 150, 105, 0.10)` | `#10B981`, tint `rgba(16, 185, 129, 0.12)` |
| **Outflows / Potential / Deferred / Overdue / Delete Hold** | `#E11D48` (`#BE123C` text AA), tint `rgba(225, 29, 72, 0.10)` | `#F43F5E` (`#FB7185` body AA), tint `rgba(244, 63, 94, 0.12)` |
| **Warning / Holiday Adjustment / Due Soon** | `#B45309`, tint `rgba(180, 83, 9, 0.10)` | `#D6C99A` (Champagne Amber), tint `rgba(214, 201, 154, 0.12)` |

---

## 2. Optical Glass Engine & Reusable Tiers

### A. Singleton WebGL SDF Refraction Engine (`static/glass/OpticalGlass.js`)
- Renders inside **one shared fixed WebGL viewport canvas** (`#optical-glass-viewport`, `z-index: 0`) over `#ambient-canvas` (`z-index: -1`)—zero multiple-context overhead.
- **Snell 3D Edge Refraction (`IOR ~1.50`):** SDF rounded-box normals trace Snell refraction strictly along curved beveled perimeters (`10px` pills/controls, `16px` surfaces/cards), keeping card centers flat and undistorted for sharp `tabular-nums` legibility.
- **Restrained RGB Edge Dispersion:** Micro chromatic splitting (`1.488 / 1.500 / 1.514`) only at the beveled rim.
- **Rigid Specular Rim Highlights:** Top-left directional inner crystal catch (`inset` rim + hairline border).
- **Automatic Fallbacks:** Seamlessly degrades to layered CSS `backdrop-filter: blur(18px) saturate(160%)` + directional specular rim shadows when WebGL is unavailable/lost or under `prefers-reduced-transparency: reduce`. Static refraction & gentle-drift freeze under `prefers-reduced-motion: reduce`.

### B. 4 Optical Glass Tiers
| Tier Class | Role | Dark Tint | Light Tint |
| --- | --- | --- | --- |
| `.optical-glass-surface` | Primary cards, KPI tiles, charts, **Stacked Card Deck** layers | `rgba(52, 75, 58, 0.28)` | `rgba(255, 253, 249, 0.72)` |
| `.optical-glass-elevated` | Slide-over drawers, modals, `OriginPopover` menus, Notifications popover, 10s Undo Toast | `rgba(20, 33, 27, 0.95)` | `rgba(255, 253, 249, 0.95)` |
| `.optical-glass-pill` | Top nav pill track, `ElasticTabs` active capsule & tracks, `ExpandableSearch`, filter pills | Frosted capsule + specular rim | Warm cream translucent capsule + rim |
| `.optical-glass-control` | Buttons, 3-arrow Stacked Deck controls (`←`, `↓/↑`, `→`), `HoldToConfirmButton`, inner wells | Translucent control bevel | Translucent control bevel |

### C. Exact CSS Token Mapping
- Light Mode: `--bg-canvas: #F1EBDD`, `--bg-card: rgba(255, 253, 249, 0.72)`, `--bg-elevated: rgba(255, 253, 249, 0.95)`, `--text-primary: #17251F`, `--text-muted: rgba(23, 37, 31, 0.68)`
- Dark Mode: `--bg-canvas: #17251F`, `--bg-card: rgba(52, 75, 58, 0.28)`, `--bg-elevated: rgba(20, 33, 27, 0.95)`, `--text-primary: #F1EBDD`, `--text-muted: rgba(241, 235, 221, 0.62)`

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
