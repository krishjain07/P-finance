# FinLedger — Master Design System (`MASTER.md`)

> Synthesized from **ui-ux-pro-max** (Swiss-grade fintech color, typography, density, and WCAG AA+ hierarchy), **apple-design** (translucent material depth, specular borders, tactile pointer-down physics, optical tracking, reduced-motion/transparency accessibility), and **impeccable** (Operate-mode restraint, zero one-sided border bars, unified button vocabulary, crisp screen architecture).

---

## 1. Product Mode & Aesthetic Direction
- **Mode:** **Operate** — desktop-first personal finance command center optimized for scan speed, numeric accuracy, calm visual trust, and effortless daily entry.
- **Dual Material Worlds:**
  - **Dark — Obsidian Vault** (default): Deep midnight navy-obsidian canvas (`#060A12`) with soft emerald & sapphire atmospheric light fields, frosted slate glass surfaces (`rgba(15, 23, 42, 0.56)`), crisp 1px specular top/edge highlights, zero visual clutter.
  - **Light — Porcelain Daylight**: Crisp cool-alabaster canvas (`#F2F6FB`) with delicate daylight sky/emerald radial fields, translucent white elevated surfaces (`rgba(255, 255, 255, 0.84)`), hairline slate borders, deep ink typography.

---

## 2. Color System (WCAG AA+ ≥ 4.5:1 Verified)

### Neutral Surface & Text Tokens
| Token | Dark (Obsidian Vault) | Light (Porcelain Daylight) | Usage |
|---|---|---|---|
| `--fl-bg` | `#060A12` | `#F2F6FB` | Base viewport canvas |
| `--fl-chrome` | `rgba(10, 16, 28, 0.78)` | `rgba(255, 255, 255, 0.76)` | Sidebar & sticky top header |
| `--fl-surface` | `rgba(17, 25, 40, 0.68)` | `rgba(255, 255, 255, 0.86)` | Primary cards, charts, tables |
| `--fl-surface-hover` | `rgba(24, 34, 53, 0.78)` | `rgba(255, 255, 255, 0.96)` | Interactive card hover |
| `--fl-well` | `rgba(6, 11, 20, 0.52)` | `rgba(241, 245, 249, 0.82)` | Recessed sub-panels, inputs, pills |
| `--fl-modal` | `rgba(13, 20, 34, 0.90)` | `rgba(255, 255, 255, 0.94)` | Floating modals & notification popover |
| `--fl-border` | `rgba(255, 255, 255, 0.09)` | `rgba(15, 23, 42, 0.09)` | Standard card & divider hairline |
| `--fl-border-strong` | `rgba(255, 255, 255, 0.17)` | `rgba(15, 23, 42, 0.16)` | Specular top rim / active input / popover edge |
| `--fl-text` | `#F8FAFC` | `#0B1220` | Primary headings & figures |
| `--fl-text-2` | `#CBD5E1` | `#334155` | Body labels, table text |
| `--fl-muted` | `#94A3B8` | `#526075` | Captions, metadata, placeholders (≥5.5:1) |

### Semantic Finance Tokens
| Meaning | Dark Hex | Light Hex | Soft Tint / Border |
|---|---|---|---|
| **Brand / Primary / Neutral Action** | `#38BDF8` | `#0369A1` | Sapphire Sky (`rgba(56,189,248,0.14)` / `0.36`) |
| **Money In / Healthy / Receivable** | `#34D399` | `#047857` | Emerald (`rgba(16,185,129,0.14)` / `0.34`) |
| **Money Out / Due / Payable / Destructive** | `#FB7185` | `#BE123C` | Rose (`rgba(244,63,94,0.14)` / `0.34`) |
| **Warning / Cash / Upcoming Due** | `#FBBF24` | `#B45309` | Amber (`rgba(245,158,11,0.14)` / `0.34`) |
| **Isolated Reserves Vault** | `#2DD4BF` | `#0F766E` | Teal (`rgba(20,184,166,0.14)` / `0.34`) |
| **Metal Asset (Silver)** | `#E2E8F0 → #94A3B8` | `#334155 → #64748B` | Platinum metallic gradient text & pill |

> **Impeccable Rule:** Never use one-sided `border-l-[3px]` accent bars on rounded cards. Express semantic state with a **full hairline border + subtle tinted surface + crisp leading dot or pill badge**.

---

## 3. Typography
- **Primary Family:** `IBM Plex Sans`, `-apple-system`, `BlinkMacSystemFont`, `SF Pro Text`, `Segoe UI`, `sans-serif` (Google Fonts weights 400, 500, 600, 700).
- **Numeric Discipline:** `font-variant-numeric: tabular-nums lining-nums` enforced globally on every `₹` figure, table cell, KPI, percentage, and date timestamp.
- **Scale & Optical Tracking (fixed `rem` scale for desktop Operate mode):**
  - Display KPI / Safe-to-Spend: `1.875rem–2.125rem` (30–34px), weight `700`, line-height `1.1`, tracking `-0.03em`
  - Page Title: `1.125rem` (18px), weight `600`, line-height `1.2`, tracking `-0.02em`
  - Primary Card KPI: `1.25rem–1.5rem` (20–24px), weight `700`, line-height `1.15`, tracking `-0.022em`
  - Section Heading: `0.9375rem` (15px), weight `600`, line-height `1.3`, tracking `-0.012em`
  - Body / Form / Table Row: `0.8125rem–0.875rem` (13–14px), weight `400/500`, line-height `1.45`, tracking `0`
  - Micro Labels / Badges: `0.6875rem–0.75rem` (11–12px), weight `600`, line-height `1.2`, tracking `+0.01em`

---

## 4. Layout Shell, Elevation & Z-Index Stack
- **Desktop Shell:** Fixed left sidebar (`248px` wide) with calm grouped navigation (`Overview`, `Money`, `Planning`, `System`) + bottom `Export Excel (.xlsx)` action.
  - **Notifications trigger is strictly in the top bar only** (never in the sidebar).
- **Top Header:** Sticky translucent chrome (`60px` height) with active screen title, concise user badge, **Bell icon + unread counter popover**, Privacy Blur toggle, and Lock Now control.
- **Content Container:** `max-w-[1320px]`, generous breathing room (`px-6 py-6` desktop, `px-4 py-4` compact), crisp `gap-5` section rhythm.
- **Elevation Radii:**
  - Cards & Panels: `18px` radius
  - Inner Wells / Rows / Inputs / Buttons: `11px`–`12px` radius
  - Modals & Popovers: `20px` radius
  - Pills & Status Badges: `9999px` full pill
- **Z-Index Contract (zero overlap):**
  - `z-0`: Static ambient canvas (`#ambient-canvas`)
  - `z-10`: Main app shell content
  - `z-30`: Sidebar, mobile bottom nav, sticky top header
  - `z-40`: Top-bar notification popover (`transform-origin: top right`)
  - `z-50`: Modal dialogs & dimming scrims
  - `z-[60]`: Toast notifications
  - `z-[70]`: Full-screen Vault Lock overlay

---

## 5. Motion & Tactile Feedback (`apple-design`)
- **Zero laggy animated blurs.** Static ambient gradients; `backdrop-filter` used only on structural chrome, primary surfaces, popovers, and modals.
- **Pointer-down press feedback:** Every interactive button, nav pill, tab button, and clickable card scales subtly (`scale(0.975)`) on `:active` in `90ms ease-out`.
- **View & surface transitions:**
  - Screen switch: crisp `180ms cubic-bezier(0.22, 1, 0.36, 1)` subtle opacity + `6px` vertical settle (`transform` + `opacity` only).
  - Modal materialize: `220ms cubic-bezier(0.22, 1, 0.36, 1)` scale `0.97 → 1` + opacity `0 → 1` with scrim fade.
  - Notification popover: anchored `transform-origin: top right` subtle drop + scale `0.96 → 1`.
  - Hover transitions: `150ms ease` on background, border specular edge, and subtle lift.
- **Accessibility Signals:**
  - `@media (prefers-reduced-motion: reduce)` — disables transforms/slides, keeps short fades.
  - `@media (prefers-reduced-transparency: reduce)` — raises panel opacity & removes `backdrop-filter`.
  - `@media (prefers-contrast: more)` — solid high-contrast borders and surfaces.

---

## 6. Unified Button Hierarchy
- **Primary (`.glass-btn-primary`):** Main commit action (`Sign In`, `Save`, `Add`, `Mark All Read`). Solid crisp sapphire in light mode; luminous sapphire gradient glass in dark mode.
- **Positive / Confirm (`.glass-btn-emerald`):** Money-in / completion (`Pay Bill`, `Settle`, `Export Excel`, `Save Recurring Income`).
- **Destructive / Urgent (`.glass-btn-rose`):** Overdue / liability / reset (`Reset All Data`, `Withdraw`, overdue `Pay Now`).
- **Secondary / Ghost (`.glass-btn-ghost`):** Neutral utility (`Cancel`, `Lock Now`, filters, `Manage`).

---

## 7. Browser Surfaces & Polish
- Custom subtle thin scrollbars themed for both Obsidian and Porcelain modes.
- Custom text selection highlight, crisp `:focus-visible` ring (`2px` sapphire with offset), `caret-color` themed.
- Native number input spin arrows removed globally.
- Privacy blur masks every `.money-val` cleanly until clicked.

---

## 8. Preservation Guarantee
This redesign replaces **only presentation** (`static/index.html` layout/styles and non-logic visual class polish in `static/app.js`). All database schemas, `finance.db` records, API routes, authentication, math formulas, IDs, `data-*` bindings, and accounting conservation remain **100% untouched**.
