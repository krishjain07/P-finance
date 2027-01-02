# FinLedger — Master Design System (`MASTER.md`)

> Complete **Optical Liquid Glass** presentation layer pairing a singleton WebGL2 SDF refraction engine ([OpticalGlass.js](file:///e:/Projects/Personal%20finance%20app/static/glass/OpticalGlass.js)) with the **Midnight Navy & Ice Slate** palette and automatic CSS frosted fallback.

---

## 1. Core Palette — Midnight Navy & Ice Slate
- **Void Midnight (`#111522`):** Dark Mode canvas base; Light Mode primary text, active nav pills, and primary buttons.
- **Deep Sapphire (`#1E263B`):** Ambient light-ribbon depth & Dark Mode crystal surface tint (`rgba(30, 38, 59, 0.28)` fallback / `rgba(30, 38, 59, 0.14)` over live WebGL refraction).
- **Slate Indigo (`#303D59`):** Hover/active optical depth & Light Mode accent.
- **Steel Blue (`#536684`):** Light Mode muted labels & subtle chart grid/divider strokes.
- **Mist Periwinkle (`#98A9C4`):** Dark Mode muted labels, prism bounce rim & secondary chart series.
- **Ice White (`#DCE3EF`):** Dark Mode primary text, active nav pills, primary CTA & Light Mode canvas tint (`#EEF2F8` softened alabaster base).

### Semantic Financial Colors (Strict Data Meaning Only)
| Meaning | Light Mode (`:root`) | Dark Mode (`html.dark`) |
| --- | --- | --- |
| **Inflows / Confirmed / This Cycle / Paid** | `#059669` (`#047857` text AA), tint `rgba(5, 150, 105, 0.10)` | `#10B981` (`#34D399` text AA), tint `rgba(16, 185, 129, 0.14)` |
| **Outflows / Potential / Deferred / Overdue / Delete Hold** | `#E11D48` (`#BE123C` text AA), tint `rgba(225, 29, 72, 0.10)` | `#F43F5E` (`#FB7185` text AA), tint `rgba(244, 63, 94, 0.14)` |
| **Warning / Holiday Adjustment / Large Variance** | `#D97706` (`#B45309` text AA), tint `rgba(217, 119, 6, 0.10)` | `#F59E0B` (`#FBBF24` text AA), tint `rgba(245, 158, 11, 0.14)` |

---

## 2. Optical Glass Engine & 4 Single-Layer Primitives

### A. Singleton WebGL SDF Refraction Engine (`static/glass/OpticalGlass.js`)
- Renders inside **one shared fixed WebGL viewport canvas** (`#optical-glass-viewport`, `z-index: 0`) over `#ambient-canvas` (`z-index: -1`), priority-sorting elevated overlays, pills, front deck cards, surfaces, and controls within `MAX_LENSES = 24`.
- **Snell 3D Edge Refraction (`IOR ~1.50`):** SDF rounded-box normals trace Snell refraction strictly along curved beveled perimeters (`10.5px` pills/controls, `18px` surfaces/cards), keeping card centers flat and razor-sharp for `tabular-nums` legibility.
- **Subtle RGB Edge Prism Dispersion:** Micro chromatic splitting (`1.476 / 1.500 / 1.524`) strictly on beveled edges, paired with Ice White directional specular rim catches and Mist Periwinkle lower-right bounce highlights.
- **No Stacked Opaque Wrappers:** When `html.optical-webgl-active` is active, Tier 1/3/4 surfaces strip redundant CSS `backdrop-filter` and opaque card fills so real WebGL refraction shines directly through. Tier 2 overlays retain `backdrop-filter` because they float over HTML content.
- **Automatic Fallbacks:** Seamlessly degrades to layered CSS `backdrop-filter: blur(18px) saturate(170%)` when WebGL is unavailable/lost or under `prefers-reduced-transparency: reduce`.

### B. 4 Optical Glass Tiers
| Tier Class | Role | Dark Tint | Light Tint |
| --- | --- | --- | --- |
| `.optical-glass-surface` | Primary cards, KPI tiles, Account/Card tiles, charts, **Stacked Card Deck** layers | `rgba(30, 38, 59, 0.28)` (`0.14` WebGL) | `rgba(255, 255, 255, 0.58)` (`0.34` WebGL) |
| `.optical-glass-elevated` | Slide-over drawers, modals, `OriginPopover` menus, Notifications popover, 10s Undo Toast | `rgba(17, 21, 34, 0.78)` | `rgba(255, 255, 255, 0.82)` |
| `.optical-glass-pill` | Floating top nav bar, `ElasticTabs` capsules & tracks, `ExpandableSearch`, filter pills | Translucent midnight capsule + specular rim | Translucent ice capsule + rim |
| `.optical-glass-control` | Buttons, 3-arrow Stacked Deck controls (`←`, `↓/↑`, `→`), `HoldToConfirmButton`, inner metric wells | Translucent optical control bevel | Translucent ice control bevel |

---

## 3. Concentric Border-Radius System (`outer = inner + padding`)
Every nested surface maintains parallel arcs with zero pinched corners:
- `--radius-outer`: `28px` (`rounded-[28px]`) — Outer cards, wallet crystal tiles, Stacked Deck cards, modals & slide-over drawer.
- `--radius-card`: `24px` (`rounded-[24px]`) — Standard containers & cards.
- `--radius-compact`: `20px` (`rounded-[20px]`) — Compact cards, floating menus & popovers.
- `--radius-inner`: `16px` (`rounded-[16px]` / `rounded-2xl`) — Tight groups & nested middle cards.
- `--radius-control`: `12px` (`rounded-xl`) — Form inputs, primary buttons, list items, inner metric wells, and calendar month tiles.
- `--radius-micro`: `10px` (`rounded-[10px]`) — Compact nested controls.
- `--radius-pill`: `9999px` (`rounded-full`) — All segmented pill tracks and their inner buttons & `ElasticTabs` capsules.

---

## 4. Strict Preservation & Motion Contract
- **Zero Functional Changes:** Database schemas, storage keys, balances, **Two-Cycle Cash Flow Waterfall**, **Full Settlement** variance tracking, IST scheduling/holiday logic, **Confirmed/Potential** & **This Cycle/Deferred** toggles, and Excel export remain 100% intact.
- **Global 60fps Motion Primitives (`static/motion/`):** `ExpandableSearch`, `ElasticTabs`, `SquashToggle`, `OriginPopover`, `HoldToConfirmButton`, `UndoToastProvider`, and `StackedCardDeck` stay wired everywhere with full reduced-motion and reduced-transparency accessibility support.
