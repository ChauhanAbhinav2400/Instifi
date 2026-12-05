---
version: 1
name: "InstiFi console"
description: "Quiet, institutional credit console. Graphite on warm paper, one signal-orange accent, Geist type, hairline structure."
---

# InstiFi console design

## 1. Intent

A lending console people trust with money. It should read like a well-made
terminal for a desk, not a landing page. Hierarchy comes from type weight,
spacing and hairlines. Colour is rare, so when it appears it means something.

Rules of thumb:

- One accent. Signal orange marks focus, the active nav item, live markers and
  the hero grid's hover cell. It is never a button fill and never decoration.
- Status colours (green, amber, red) appear only in badges, notes and alerts.
- The lime block mark (`apps/web/public/favicon.svg`) is the only logo and icon.
  It appears as-is beside the wordmark; never recolour it to the accent.
- No glows, no gradients on controls, no offset "brutalist" shadows, no rainbow
  stripes. Elevation exists only for floating layers (menus, dialogs, toasts).

## 2. Tokens

All tokens live at the top of `apps/web/src/styles.css` and resolve through
`light-dark()`. `<html data-theme>` forces a theme; otherwise the OS decides.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#f6f6f3` | `#0c0c0d` | page |
| `--surface` | `#ffffff` | `#141415` | panels, cards, inputs |
| `--surface-2` | `#f0efeb` | `#1b1b1d` | empty states, inset blocks, hover |
| `--fg` | `#151514` | `#ededeb` | text, primary button fill |
| `--fg-muted` | `#5e5d59` | `#a2a19c` | secondary text |
| `--fg-subtle` | `#8b8a85` | `#6e6d69` | hints, captions |
| `--line` | `#e4e3de` | `#242427` | every border and divider |
| `--accent` | `#e2560b` | `#ff7a33` | focus, active, live |
| `--success` / `--warning` / `--danger` | | | status only, each with a `-soft` tint |

Radius: controls 8px, cards 12px, hero 16px, badges 6px.

## 3. Type

| Role | Font | Size |
|---|---|---|
| Hero headline | Geist 600, -0.04em | clamp 34–54px |
| Page title (h1) | Geist 600, -0.025em | 28px |
| Panel title | Geist 600 | 15px |
| Body | Geist 400 | 14px / 1.55 |
| Labels, hints | Geist 500 / 400 | 12–13px |
| Stat figures | Geist 500, tabular-nums | 28px |
| Addresses, hashes, amounts in tables | Geist Mono | 12–13.5px |

Never use mono for headings, and never letter-space body text.

## 4. Components

- **Button.** Primary is solid `--fg` on `--bg` (ink button). Secondary is a
  surface with a strong hairline. Ghost has no chrome. Danger is solid red. Link
  is an underlined label. Height 36 (sm 30, lg 42).
- **Panel.** Surface, 1px line, 12px radius, 20/24 padding. The header holds the
  title, an optional one-line description and right-aligned actions (links get a
  trailing arrow). Warning and danger panels tint the border and put a status dot
  before the title; they do not fill the panel with colour.
- **Stat strip.** Summary figures sit in one container split by hairlines, not as
  four separate cards.
- **Lists.** Rows split by hairlines. Selected rows get `--accent-soft` with a 2px
  accent inset on the left.
- **Empty, error and loading states.** A quiet `--surface-2` block with centred
  text. Skeletons shimmer. Never draw dashed boxes.
- **Alerts and notes.** Soft tone background, with the tone colour on the title
  only. Inline notes are one line led by a 6px status dot.
- **Badges.** Soft tone fill with tone text, 22px high, sentence or upper case as
  the data gives it.
- **Nav.** Plain text links. The active item gets `--fg` text and a 2px accent
  bar on the bottom edge of the top bar.

## 5. React Bits

Adapted copies live in `apps/web/src/ui/reactbits`, without the `motion`
dependency, and all respect `prefers-reduced-motion`. Use each for its one job
only:

| Component | Where | Why |
|---|---|---|
| Squares | Overview hero background only | the one signature visual: a drifting hairline grid, masked to the right |
| BlurText | Overview hero headline only | a single entrance moment |
| CountUp | `StatTile` figures | numbers feel live |
| AnimatedList | Live activity feed | new records stagger in |
| SpotlightCard | Offer, loan and agent cards | a faint pointer light on clickable record cards |

Do not add another effect without removing one. Do not use SpotlightCard on
panels or static content.

## 6. Motion

120–180ms, `cubic-bezier(0.2, 0.7, 0.2, 1)`. Colour and border swaps on hover,
1px press on buttons, a 6px rise for dialogs and toasts. No hover lift on cards,
no parallax, no springs.

## 7. Responsive

Breakpoints are 640, 960 and 1080. Below 960 the nav collapses into a
full-screen list, split layouts stack, and the stat strip goes 2×2. Below 640
forms go to one column, and the hero grid fades in from the bottom edge
instead of the right.
