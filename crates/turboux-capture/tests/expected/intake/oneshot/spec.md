# Intake spec: oneshot

Skeleton written by turboux intake check on <DATE>. Source: `<PROJECT>/intake/oneshot/page.html`. Facts: report.md. Describe what the screen DOES; do not copy its CSS, sizes or names.

## Goal

TBD.

## Place in the flow

TBD.

## States

TBD.

## Blocks

Measured: 2 boxed blocks. Give each block a pattern of the vocabulary (tabs, rotating filter, tile grid, ribbon, list, popup).

## Data

TBD.

## Input

Measured prompt axes: LB/RB, LT/RT. List each action on pad and on keyboard.

## New needs

Measured: 5 distinct computed values are not tokens; fonts not in the registry: Noto Sans.

## Rule conflicts

- nav.single-tabs: 2 tab-style axes on one page: LB/RB (glyph), LT/RT (keys PageUp/PageDown)
- grid.block-on-grid: 1 block edges are 0.5 to 6 px from a grid line
- token.no-raw-value: 6 distinct raw values in the page text and 5 distinct computed values are not tokens
- fonts: fonts not in the token registry: Noto Sans
- offline: 2 network request(s) blocked: the page needs files or services outside of it
- offline: 1 file(s) that the page loads are not in it (404), for example /missing.png
- page-errors: 1 page error(s)

## Open questions

Each question with a default answer.
