---
version: alpha
name: "Mistral x OpenCode: Blockwork"
description: "Blocky, vibrant red-orange-yellow, terminal-minimal. Mistral's single-voltage orange and sunshine ladder, set on OpenCode's cream/ink canvas, sharp geometry, Jersey 25 pixel display type over monospace text."
---

## 1. Concept

Mistral supplies the heat: one saturated orange, a yellow ladder, a sunset stripe.
OpenCode supplies the structure: cream canvas, near-black ink, monospace text, zero decorative rounding. Jersey 25 adds the pixel-blocky headline voice.
Result: a flat, grid-locked, terminal-flavoured UI where color arrives in solid blocks, never gradients on controls, never soft shadows.

Rules of thumb:

- Color lives in **blocks** (full-width bands, tiles, buttons), not in text decoration.
- One loud color per viewport region. Orange is the voltage; yellow and red are supporting blocks.
- Everything is rectangular. If it looks friendly, remove it.

## 2. Color

### Neutrals (OpenCode)

| Token | Hex | Use |
|---|---|---|
| canvas | #fdfcfc | page background |
| ink | #201d1d | text, borders, dark blocks |
| ink-soft | #4a4545 | secondary text |
| rule | #201d1d | all 2px borders (same as ink, borders are loud) |
| cream | #fff8e0 | alt bands, form panels, footer (Mistral) |

### ROY ramp (Mistral, one red added)

| Token | Hex | Use |
|---|---|---|
| red | #e5271a | destructive, errors, rare emphasis block (added, not from Mistral) |
| primary-deep | #cc3a05 | pressed / hover on primary |
| primary | #fa520f | primary CTA, active tab, hero block |
| amber | #ffa110 | secondary block, badges |
| sunshine | #ffb83e | highlights, selected rows |
| yellow | #ffd06a | soft block, tags, code-highlight bg |
| on-primary | #ffffff | text on orange/red |
| on-yellow | #201d1d | text on amber/yellow (never white) |

### Rules

- Text is always ink on canvas/cream/yellow, white on orange/red.
- No gradients on UI. The only gradient allowed is the **sunset stripe** (section 8).
- No second accent hue: no blue, green or purple. Status colors reuse the ramp (error = red, warning = amber, success = ink block with yellow check).

## 3. Typography

Pixel display + monospace text. Jersey 25 gives the blocky, arcade-scoreboard voice; the mono keeps it terminal-minimal.

| Role | Font | Fallback |
|---|---|---|
| Display, headings, labels | **Jersey 25** (Google Fonts) | `"Silkscreen", "Press Start 2P", monospace` |
| Body, UI text, code | **Berkeley Mono** (OpenCode) | `"JetBrains Mono", "IBM Plex Mono", ui-monospace, monospace` |
| Optional single hero word | PP Editorial Old (Mistral) | skip if unlicensed |

Load Jersey 25: `https://fonts.googleapis.com/css2?family=Jersey+25&display=swap`

Jersey 25 has **one weight (400)**. Never use bold or faux-bold on it; hierarchy comes from size, color blocks and uppercase. It is designed around a pixel grid, so it renders sharpest at larger, round sizes (24, 48, 72, 96). Avoid fractional sizes and set `font-smooth: never` / `-webkit-font-smoothing: none` on display text if it looks blurry.

| Token | Font | Size / line | Use |
|---|---|---|---|
| display | Jersey 25 | 96 / 88 | hero headline, uppercase |
| h1 | Jersey 25 | 56 / 56 | section titles |
| h2 | Jersey 25 | 36 / 40 | block titles |
| h3 | Jersey 25 | 24 / 28 | card titles |
| label | Jersey 25 | 20 / 20, `letter-spacing: 0.04em`, uppercase | buttons, nav, badges, tabs |
| body | Mono | 15 / 24, weight 400 | paragraphs |
| body-strong | Mono | 15 / 24, weight 700 | emphasis inside body |
| code | Mono | 13 / 20 | inline and block code |

Mobile: display drops to 56, h1 to 40, labels stay 20. Max line length 72ch for body.

## 4. Shape and Elevation

- **Containers (cards, panels, tiles, inputs wrappers): radius 0.**
- **Interactive elements (buttons, inputs, tags): radius 4px max** (OpenCode's two-value vocabulary).
- Borders: **2px solid ink** on cards, inputs, buttons.
- Elevation: none by default. Emphasis uses a **hard offset shadow**, no blur: `box-shadow: 6px 6px 0 #201d1d`. Hover on a tile shifts it `-2px,-2px` and grows the shadow to `8px 8px 0`.
- Never use blur shadows, glassmorphism, or opacity tricks for depth.

## 5. Layout

- 12-col grid, 1200px max width, 24px gutters. Base spacing unit 8px: 4, 8, 16, 24, 32, 48, 64, 96.
- Sections are **full-bleed color bands** alternating canvas / cream / orange / ink, separated by a 2px ink rule.
- Content inside a band sits on the grid; tiles butt up against each other with shared 2px borders (no gaps) when forming a block grid.
- Hero: left-aligned display text on an orange block, with a 2x2 or 3x2 tile grid (ramp colors) beside or below it.

## 6. Components

### Button

- **Primary:** bg primary, text white, 2px ink border, radius 4, padding 12 x 20, label type. Hover: bg primary-deep. Active: translate 2px,2px and drop the offset shadow. Shadow at rest: `4px 4px 0 #201d1d`.
- **Secondary:** bg canvas, text ink, 2px ink border. Hover: bg yellow.
- **Ghost / link:** ink text, 2px underline in orange, hover fills underline to a yellow block behind text.
- **Danger:** bg red, text white.
- Disabled: bg cream, text ink-soft, dashed 2px border, no shadow.

### Input

- bg canvas, 2px ink border, radius 4, mono text. Focus: border stays ink, add `4px 4px 0 #fa520f` shadow (no glow ring). Error: border red, helper text red, label prefixed with `!`.

### Card / Tile

- radius 0, 2px ink border, padding 24. Variants by fill: canvas, cream, yellow, amber, orange, ink. Title in h3, one line of body, optional label badge top-left. Interactive tiles get the hard-shadow hover.

### Badge / Tag

- radius 0 or 4, 2px ink border, label type, fill from ramp. Status: `LIVE` = orange, `BETA` = yellow, `ERROR` = red, `DRAFT` = canvas.

### Nav

- Full-width bar on canvas, 2px ink bottom rule. Logo in Jersey 25. Links in label type. Active item: solid orange block behind text (white text), not an underline. CTA at far right is the primary button.

### Tabs

- Rectangular, joined, 2px ink borders. Active tab = orange fill, white text. Inactive = canvas.

### Table

- 2px ink outer border, 1px ink row rules, header row ink bg with canvas text, selected row sunshine bg, zebra optional with cream.

### Code block

- bg ink, text cream, 2px ink border, radius 0, 6px 6px 0 orange offset shadow. Inline code: yellow bg, ink text, radius 2.

### Footer

- Cream band, 2px ink top rule, link columns in label type, sunset stripe above the copyright line.

## 7. Motion

- Fast and mechanical: 120ms, `steps`-feeling ease (`cubic-bezier(0.2, 0, 0, 1)`).
- Allowed: translate on hover/press, color swap, border-color swap, caret blink.
- Not allowed: fades longer than 150ms, springs, parallax, scale-up zooms.

## 8. Signature elements

1. **Sunset stripe:** a 12px full-width band, hard-stop stacked blocks (no blending): red, orange, amber, sunshine, yellow in equal segments. Place above the footer and optionally under the hero.
2. **Block grid hero:** tiles in ramp colors with one ink tile carrying a mono code snippet.
3. **Prompt line:** section labels written like terminal prompts: `> features`, `> pricing`, in label type with an orange `>`.

## 9. Do / Don't

Do

- Use solid color blocks and 2px ink borders.
- Keep copy short; Jersey 25 uppercase for headings, mono for everything you read.
- Let orange be the only thing that is truly loud on screen.

Don't

- Round containers, add blur shadows, or use gradients on controls.
- Introduce blue/green/purple.
- Put white text on yellow or amber.
- Bold Jersey 25, or use it for body text or long paragraphs.
- Use more than three ramp colors in one viewport.

## 10. Responsive

- Breakpoints: 640, 960, 1200.
- Block grids collapse 3 -> 2 -> 1 columns; tiles keep borders and shadows.
- Nav collapses to a hamburger opening a full-screen orange block with stacked label links.
- Touch targets 44px minimum; display type scales to 40px on mobile.

## 11. Agent prompt

> Build the page strictly following DESIGN.md. Flat, blocky, red-orange-yellow on cream and ink, Jersey 25 for headings and labels over Berkeley Mono/JetBrains Mono body text, 2px ink borders, radius 0 on containers and 4px on controls, hard offset shadows only, orange as the single loud accent.

---

## Implementation map (InstiFi)

- Tokens, type scale and all component skins: `apps/web/src/theme.css` (loaded after
  `styles.css`, so it is the authoritative layer).
- Fonts and theme colour: `apps/web/index.html`, `apps/web/src/main.tsx`.
- Nav, mobile overlay and footer blocks: `apps/web/src/app/AppShell.tsx`.
- Hero block grid, prompt line and sunset stripe: `apps/web/src/features/overview/OverviewPage.tsx`,
  `apps/web/src/ui/Panel.tsx`.
- Hard rules enforced in code review: containers radius 0, controls radius 4,
  no gradient outside `.sunset-stripe`, no blur shadows, no blue/green/purple.
