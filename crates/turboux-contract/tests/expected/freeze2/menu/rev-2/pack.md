# Work pack: menu, revision 2

## 1. Scope

- Project: Live demo.
- Screen: `menu`. Revision 2, frozen 2026-01-02T03:04:05.678Z.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: tux 0.1.0.
- Files: `contract.json` (the measured contract), one PNG per state, this pack, `diff.md` (changes since revision 1).
- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.
- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.

## 2. States

| State | Title | State key | Picture | Elements with no ID |
|---|---|---|---|---|
| `menu.main` | Main menu, first item | `menu` | [menu.main.png](menu.main.png) | 1 |
| `menu.focus.settings` | Main menu, focus on Settings | `menu` | [menu.focus.settings.png](menu.focus.settings.png) | 1 |
| `fr.menu.main` | FR: Main menu | `menu` | [fr.menu.main.png](fr.menu.main.png) | 1 |
| `quit.main` | Quit confirm, focus on No | `menu/quit` | [quit.main.png](quit.main.png) | 2 |
| `quit.focus.yes` | Quit confirm, focus on Yes | `menu/quit` | [quit.focus.yes.png](quit.focus.yes.png) | 2 |

![menu.main](menu.main.png)

## 3. Elements (rectangle in the default state `menu.main`)

| ID | Component | Count | Rectangle | Text |
|---|---|---|---|---|
| `menu.panel` | panel | 1 | [80, 180, 410, 760] |  |
| `menu.item[*]` | menu.item | 4 | [80, 220, 410, 72] | Play |
| `menu.news` | panel | 1 | [530, 180, 1310, 760] |  |
| `menu.news.title` | title | 1 | [570, 220, 1230, 53] | Season of Lanterns |
| `menu.news.text` | text | 1 | [570, 289, 900, 72.78] | A new set of routes and rewards is open. |
| `menu.news.card` | card | 1 | [570, 400, 1230, 400] |  |
| `menu.meta.build` | text | 1 | [570, 883, 90.75, 27] | Build 0.4.2 |
| `menu.meta.region` | text | 1 | [676.52, 883, 110.61, 27] | Region West |
| `shared.header` | header | 1 | [83.5, 60, 1760, 81] |  \|x\| &lt;b&gt; &amp; "q" |
| `shared.title` | title | 1 | [83.5, 73.5, 116.59, 54] | Home \|x\| &lt;b&gt; &amp; "q" |
| `shared.crumbs` | breadcrumb | 1 | [224.09, 86.5, 117.36, 28] | DEMO GAME \|x\| &lt;b&gt; &amp; "q" |
| `shared.bar` | action.bar | 1 | [80, 980, 1760, 40] |  |
| `shared.bar.prompt[*]` | action.prompt | 2 | [1561.56, 980, 134.41, 40] |  |

## 4. Assets and provenance

No asset file is shown in these states.

## 5. Open lint findings

- `grid.block-on-grid`: 2

- warning `grid.block-on-grid` `menu.main` near miss: left edge 83.5 is +3.5 px from line 80 (block head)
- warning `grid.block-on-grid` `menu.focus.settings` near miss: left edge 83.5 is +3.5 px from line 80 (block head)

## 6. Open feedback comments

No open comment on the elements of this screen.


## 7. Data

No data field is written in `screen.json`. The screen owner adds each field that the game must give.

## 8. Input

Measured intents come from the action bar of each state. Authored intents come from `screen.json`.

| Intent | Label | Gamepad | Keyboard | States | Source |
|---|---|---|---|---|---|
| `key-enter` | - | - | Key_Enter | 4 states | measured |
| `key-esc` | - | - | Key_Esc | 4 states | measured |

## 9. Focus

- On open: not written.
- After back: not written.

## 10. Bindings

No binding file (`bindings/unreal.json`).

## 11. Tokens

No token registry (`tokens/tokens.json`).

## 12. Changes since revision 1

See `diff.md`: 18 change(s).
