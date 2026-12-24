# Karva theme spec (modern) — for Codex

**Goal:** a modern, professional look in the style of current product tools (Linear, Vercel, Raycast) using the chosen **Prisma palette**: deep ink-teal (Prismacolor Cool Grey 90) for text and primary actions, orange as the brand accent, sunburst yellow and light aqua for states, light and dark mode. The reference implementation is **`karva-theme-modern.html`**: copy its `:root` tokens and component CSS. This document explains the rules behind them.

This **replaces** the earlier warm-beige theme (`karva-theme.html`), which felt dated, and the neutral/Coolors variants in `karva-palettes.html` (comparison only). Keep those files only for history.

**Palette source → role**

| Prismacolor | Approx. hex | Role |
|---|---|---|
| Cool Grey 90 (PC1067) | `#243D4A` | Primary buttons; tints text, borders and shadows |
| Orange (PC917) | `#D57A45` | Brand accent: logo, progress, active tab, highlights; `#A8521F` for link text |
| Sunburst Yellow | `#E3B032` | Draft status, logo gradient |
| Light Aqua (PC992) | `#87B6C1` | Approved status background, page glow, approved text in dark mode |
| Cobalt Turquoise (PC105) | `#4A7A88` → `#2F6672` | Approved text in light mode (darkened for contrast) |
| Black (PC935) | — | Not used; Cool Grey 90 replaces it |

**Scope:** visual theme and shared components only. Do not change data, routes or app behaviour. Apply to Home first, then roll out to every screen.

---

## 1. Principles

1. **Teal-tinted neutral base, one brand colour.** Cool greys and ink-teal carry the UI; orange appears only for brand, progress, highlights and the active indicator. Yellow and aqua are reserved for status.
2. **Primary actions are ink, not colour.** The main button is ink-teal `#243D4A` (light ink in dark mode), never orange. This is the single biggest "modern" signal.
3. **Tokens only.** Every colour, size, radius, shadow and spacing value comes from a token.
4. **Light and dark are equal.** Every screen must work in both; never hardcode a colour that only works on light.
5. **Separation by layers, not lines.** Soft shadows, translucent borders and background layers; avoid outlines on everything.
6. **Less text.** Short labels; shortcuts live inside buttons; helper text only when it changes a decision.
7. **No mixed signals.** A status and its controls agree (a Draft track never shows a filled ✓).

---

## 2. Tokens (copy into the global stylesheet)

```css
:root {
  color-scheme: light;
  /* Neutrals (slightly teal-tinted) */
  --bg: #F5F7F8;
  --surface: #FFFFFF;
  --surface-2: #F1F5F6;      /* subtle fills inside cards */
  --surface-hover: #E9EFF1;
  --segment: #E8EEF0;        /* segmented-control track */
  --segment-active: var(--surface);  /* active item on the track */
  --border: rgba(20, 32, 42, .09);
  --border-strong: rgba(20, 32, 42, .16);
  --text: #14202A;
  --text-2: #4A5A63;
  --text-3: #62727B;
  /* Primary action = ink teal (Cool Grey 90) */
  --primary: #243D4A;
  --primary-hover: #1A2F3A;
  --on-primary: #FFFFFF;
  /* Brand accent = orange */
  --accent: #D57A45;         /* progress, active tab underline, logo */
  --accent-text: #A8521F;    /* accent used as text (links) */
  --accent-soft: rgba(213, 122, 69, .16);  /* evidence highlights */
  --glow: rgba(135, 182, 193, .22);        /* light-aqua page glow */
  /* Status */
  --success: #2F6672;  --success-soft: rgba(135, 182, 193, .26);  /* approved: teal on aqua */
  --draft: #7A5A00;    --draft-soft: rgba(227, 176, 50, .22);     /* draft: on sunburst yellow */
  --focus: 0 0 0 3px rgba(213, 122, 69, .32);
  --logo-a: #E3B032; --logo-b: #D57A45;    /* logo gradient: yellow → orange */

  /* Type */
  --font: "Geist", ui-sans-serif, system-ui, sans-serif;
  --mono: "Geist Mono", ui-monospace, SFMono-Regular, monospace;
  --fs-xs: 12px; --fs-sm: 13px; --fs-md: 14px; --fs-lg: 16px; --fs-xl: 28px;

  /* Space (4px grid) */
  --s1: 4px; --s2: 8px; --s3: 12px; --s4: 16px; --s5: 20px; --s6: 24px; --s8: 32px; --s10: 40px;

  /* Radius (nested rule: inner = outer − padding) */
  --r-xs: 6px;    /* kbd, highlights */
  --r-sm: 8px;    /* segmented items, icon buttons, small buttons, logo */
  --r-md: 10px;   /* buttons, inputs, quote boxes */
  --r-lg: 16px;   /* cards, popovers, modals */
  --r-pill: 999px;/* status badges only */

  /* Elevation */
  --shadow-xs: 0 1px 2px rgba(20, 32, 42, .06);
  --shadow-card: 0 1px 2px rgba(20, 32, 42, .05), 0 8px 24px -12px rgba(20, 32, 42, .12);
  --shadow-btn: inset 0 1px 0 rgba(255, 255, 255, .14), 0 1px 2px rgba(20, 32, 42, .24);

  --ease-out: cubic-bezier(.23, 1, .32, 1);
}

/* Dark: apply under both selectors (system setting, and manual toggle) */
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { /* same values as below */ } }
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0E171C; --surface: #15222A; --surface-2: #1A2A33; --surface-hover: #20323C; --segment: #182630; --segment-active: #2B414D;  /* --surface would be invisible on the dark track */
  --border: rgba(255, 255, 255, .08); --border-strong: rgba(255, 255, 255, .16);
  --text: #E8EEF0; --text-2: #A7B6BD; --text-3: #8A9BA3;
  --primary: #E8EEF0; --primary-hover: #FFFFFF; --on-primary: #0E171C;
  --accent: #E8935F; --accent-text: #F0A877; --accent-soft: rgba(232, 147, 95, .18); --glow: rgba(135, 182, 193, .10);
  --success: #87B6C1; --success-soft: rgba(135, 182, 193, .16);
  --draft: #E3B032; --draft-soft: rgba(227, 176, 50, .14);
  --focus: 0 0 0 3px rgba(232, 147, 95, .35);
  --shadow-card: 0 1px 0 rgba(255, 255, 255, .03) inset, 0 8px 24px -12px rgba(0, 0, 0, .6);
  --shadow-btn: inset 0 1px 0 rgba(255, 255, 255, .4), 0 1px 2px rgba(0, 0, 0, .4);
}
```

**Theme switching:** follow the system setting by default; a moon icon button in the top bar toggles `data-theme="light|dark"` on `<html>` and stores the choice in `localStorage` (wrap in try/catch).

**Fonts:** Geist 400/500/600/700 and Geist Mono 400/500 (Google Fonts or self-hosted), Vazirmatn 500 only for "کاروا" in the wordmark.

**Contrast (WCAG AA, 4.5:1):** light — white on `--primary` ≈ 11:1, `--text-2` ≈ 7:1, `--text-3` ≈ 5:1 on white and ≈ 4.6:1 on `--bg`, `--accent-text` ≈ 5.4:1, draft and approved badge text ≈ 5.5:1 on their soft backgrounds; dark — `--text-3` ≈ 5:1 on `--surface-2`. `--accent` (#D57A45) and the raw yellow/aqua are **not** text colours on light backgrounds; use `--accent-text`, `--draft`, `--success`. Re-check any new pair.

---

## 3. Typography

| Use | Font / size | Weight & tracking | Colour |
|---|---|---|---|
| Page title (one per screen) | Geist 28 (24 on mobile) | 600, −0.035em, line-height 1.15 | text |
| Card title | Geist 16 | 600, −0.015em | text |
| Body, key values | Geist 14 | 400 / 500 | text |
| Secondary, table cells, tabs | Geist 13 | 400–500 | text-2 |
| Labels ("Extracted", "From your CV") | Geist 12 | 500, +0.02em, sentence case | text-3 |
| Counts, timestamps, shortcut keys | **Geist Mono** 11–12 | 400–500 | text-3 |

- Use `font-variant-numeric: tabular-nums` on numbers in proportional text.
- No condensed or poster fonts in the UI. Sentence case everywhere (no ALL-CAPS labels).
- Max three weights per screen.

---

## 4. Components

### Top bar
- Sticky, 60px, translucent: `background: color-mix(in srgb, var(--bg) 72%, transparent)` + `backdrop-filter: saturate(180%) blur(12px)`, bottom hairline.
- Brand: 26px logo mark (yellow→orange gradient `var(--logo-a) → var(--logo-b)`, `--r-sm`, white "K" 14/700) + "Karva" 16/600 −0.02em + "کاروا" Vazirmatn 13 `--text-3`.
- **Navigation = segmented control:** track `--segment`, padding 4px, radius 12px; items 13/500 `--text-2`, padding 6px 12px, `--r-sm`; active item `--segment-active` + `--shadow-xs` + `--text`. Hidden below 900px (use a menu there).
- Right side: theme toggle (icon button) and ChatGPT status (ghost small button: 8px dot with a 3px soft ring + "ChatGPT" + chevron → popover with account, usage this week, Disconnect). Dot colour = state (green connected, amber attention, red disconnected).

### Page header
- Title + one-line subtitle (`--text-2`), 40px top padding. Home uses a time-based greeting ("Good morning/afternoon/evening").

### Buttons
- 36px high (small 30px), padding 0 16px (small 0 12px), radius `--r-md` (small `--r-sm`), 14/500.
- **Primary:** `--primary` fill, `--on-primary` text, `--shadow-btn`. Max **one** per region.
- **Secondary:** `--surface`, 1px `--border-strong`, `--shadow-xs`.
- **Ghost:** transparent, `--text-2`; hover `--surface-hover` + `--text`.
- Shortcut hints inside the button as `.kbd`: Geist Mono 11/500, 1px `--border`, `--r-xs`, padding 3px 5px. On primary: transparent background, border and text at 30% / 75% of `--on-primary`. Hidden below 900px.
- Press: `scale(.97)`, 120ms `--ease-out`. Focus: `box-shadow: var(--focus)` on `:focus-visible`.

### Icon buttons
- 30×30, `--r-sm`, no border, `--text-3`. Hover `--surface-hover` + `--text`; approve variant hovers to `--success-soft` + `--success`. Always `aria-label`.

### Status badges
- 22px, padding 0 8px, `--r-pill`, 12/500, no border, **6px dot in `currentColor` before the label**.
- Draft: `--draft-soft` / `--draft` (yellow). Approved: `--success-soft` / `--success` (aqua/teal). Never use the orange accent for status. New states need a soft-background/strong-text pair that passes 4.5:1.

### Cards
- `--surface`, 1px `--border`, `--r-lg`, `--shadow-card`, `overflow: hidden`.
- Header padding 20px 24px: title + optional subtitle; actions right (ghost + secondary small).
- Footer padding 16px 24px with a top hairline; helper notes in the footer use `--surface-2`.
- One level of nesting max (a quote box inside a card is fine; no card in a card).

### Progress ring
- 40px SVG, radius 16, stroke 4, track `--surface-hover`, fill `--accent` with round caps, starting at 12 o'clock.
- Value via `stroke-dashoffset` (circumference 100.53), transition 400ms `--ease-out`.
- Label beside it: "**1** of 19" (number 600 `--text`, rest `--text-2`).

### Tabs (categories)
- Text tabs 13/500 `--text-2`; count after the label in Geist Mono 12 `--text-3`.
- Active: `--text` + 2px `--accent` underline on the container's bottom hairline. Scroll horizontally on small screens (hidden scrollbar).

### Fact + evidence
- Left: label "Extracted", then a definition list (label column 112px, 13 `--text-3`; value 14/500).
- Right column on `--surface-2` with a left hairline: label "From your CV · page N", quote box (`--surface`, 1px `--border`, `--r-md`, padding 16px, line-height 1.7, `--text-2`).
- Supported parts wrapped in `<mark>`: `--accent-soft` background, `--text`, `--r-xs`, padding 1px 4px. Fields without a highlight must be flagged "inferred, please check".
- Link "Open CV →" 13/500 `--accent-text`, underline on hover only.

### Tables / lists
- Rows 52px, top hairline, cell padding 0 24px; row hover `--surface-2`.
- First column 14/500 `--text`; others 13 `--text-2`; status and action columns shrink to content.
- Below 900px drop secondary columns instead of wrapping.

### Activity timeline
- Rows: 28px icon tile (`--surface-2`, 1px `--border`, `--r-sm`, 14px line icon in `--text-2`) + text 14 + time right-aligned (Geist Mono 12, `--text-3`).
- Date in the card header as a label. Empty state only when nothing has happened; never example data.

### Icons
- Line icons (Lucide style), stroke 1.8–2, 14–16px, `currentColor`.

---

### Where this lives in the code

`web/theme-tokens.css` holds every value and `web/styles.css` every shared component; pages add no styles of their own. Use the shared pieces in `web/components/` (`PageIntro`, `Steps`, `Notice`, `Dialog`, `FactReview`, `TagInput`, `TrackBadge`) before writing new ones. Facts are reviewed only through `FactReview`. A claim missing from the CV gets the warning notice and a "Not in CV" badge, and Confirm loses its primary style.

## 5. Layout

- Content max width 1160px, side padding 24px (16px below 900px).
- Page background: `radial-gradient(900px 360px at 50% -120px, var(--glow), transparent 70%), var(--bg)` — a very faint light-aqua glow at the top only.
- Vertical rhythm: page header → 24px → cards, 24px gap between cards.
- Home: review card full width; below it a 2fr / 1fr grid (tracks / activity), `align-items: start`.
- Below 900px: single column; `min-width: 0` on grid children; **no horizontal page scroll at 375px**.

---

## 6. Motion

| Interaction | Motion |
|---|---|
| Button / icon button press | `scale(.97)` / `scale(.94)`, 120ms `--ease-out` |
| Hover colour/background | 150ms `ease`, only in `@media (hover: hover) and (pointer: fine)` |
| Progress ring update | `stroke-dashoffset`, 400ms `--ease-out` |
| Next fact after Confirm (mouse) | opacity + `blur(2px)` crossfade, ~160ms |
| Next fact after Confirm (keyboard) | **no animation** |
| New activity row | opacity + `translateY(4px→0)`, 200ms `--ease-out` |
| Nav / tab switch, theme switch | instant |
| Pulsing status dot | only while an agent is actually running |

- Animate only `transform`, `opacity`, `filter`, `stroke-dashoffset`. Never `transition: all`.
- `prefers-reduced-motion: reduce`: remove transforms; keep short fades.

---

## 7. Do / Don't

| Do | Don't |
|---|---|
| Ink-teal primary button | Coloured (orange) primary buttons |
| Orange only for brand, progress, highlights, active tab | Orange for statuses, body text, or several buttons |
| Yellow = draft, aqua/teal = approved | Raw palette colours as text on light backgrounds |
| Teal-tinted greys and shadows from the tokens | Pure grey `#888` or black shadows mixed in |
| Translucent borders + soft shadows | Solid dark outlines on everything |
| Segmented control for main nav | Pills with different sizes and weights |
| Geist Mono for counts, times, keys | Mixed fonts for numbers |
| Sentence-case labels | ALL-CAPS labels |
| Design every screen in light and dark | Hardcoded light-only colours |
| Real activity or honest empty state | Example data in logs |
| Test at 1280px and 375px, both themes | Ship without checking narrow screens or dark mode |

---

## 8. Acceptance checklist

- [ ] All values in components come from tokens (search for hex codes and raw `px` outside the token file).
- [ ] UI uses Geist and Geist Mono only (Vazirmatn only in the wordmark).
- [ ] Radii used: 6, 8, 10, 16, pill (and 12 for the nav track) — nothing else.
- [ ] One primary button per region; primary is ink-teal (`--primary`), never orange.
- [ ] Light and dark both correct; theme toggle persists.
- [ ] Every interactive element has a visible `:focus-visible` style and works by keyboard.
- [ ] No horizontal page scroll at 375px; tabs scroll inside their row.
- [ ] Reduced motion removes transform animations.
- [ ] Home matches `karva-theme-modern.html` at 1280px in light and dark.
