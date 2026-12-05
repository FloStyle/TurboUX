# Intake check: oneshot

Date <DATE>. Source `<PROJECT>/intake/oneshot/page.html`. Page title "One shot", 9 elements, viewport 1920 x 1080. Picture: [capture.png](capture.png).

## Findings

- error `nav.single-tabs`: 2 tab-style axes on one page: LB/RB (glyph), LT/RT (keys PageUp/PageDown)
- warning `grid.block-on-grid`: 1 block edges are 0.5 to 6 px from a grid line
- warning `token.no-raw-value`: 6 distinct raw values in the page text and 5 distinct computed values are not tokens
- warning `fonts`: fonts not in the token registry: Noto Sans
- warning `offline`: 2 network request(s) blocked: the page needs files or services outside of it
- warning `offline`: 1 file(s) that the page loads are not in it (404), for example /missing.png
- warning `page-errors`: 1 page error(s)

## Grid

2 blocks, 8 edges: 2 on a line, 1 near miss, 5 off the grid.

| Block | Edge | Value | Line | Delta |
|---|---|---|---|---|
| `div.p` | left | 79 | 76 | 3 |

## Navigation

- Axis LB/RB (tabs), seen by glyph.
- Axis LT/RT (tabs), seen by keys PageUp/PageDown.

Rule conflict: more than one tab-style axis. A second level must use another pattern (rotating filter).

## Raw values (not tokens)

| Group | Page text (distinct) | Computed (distinct) | Most used computed values |
|---|---|---|---|
| color | 3 | 1 | `rgb(18, 52, 86)` x1 |
| fontSize | 1 | 1 | `13px` x1 |
| radius | 1 | 1 | `6.5px` x1 |
| fontFamily | 1 | 2 | `sans-serif` x5, `Noto Sans, sans-serif` x1 |

## Fonts

- Used: sans-serif, Noto Sans.
- Not in the registry: Noto Sans.
- Faces that did not load: -.

## Network and errors

- Requests: 5. Blocked: 2. Missing files (404): 1. External references in the text: 4.
  - `http://203.0.113.5/x`
  - `https://fonts.example.invalid/x.css`
  - `https://img.example.invalid/a.png`
  - `ws://203.0.113.5:9/`
- Page errors: 1.
  - expected page error
