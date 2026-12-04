# Work pack: menu, revision 1

## 1. Scope

- Project: Live demo.
- Screen: `menu`. Revision 1, frozen DATE.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: TOOL.
- Files: `contract.json` (the measured contract), one PNG per state, this pack.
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
| `shared.header` | header | 1 | [80, 60, 1760, 80] |  |
| `shared.title` | title | 1 | [80, 73.5, 116.59, 53] | Home |
| `shared.crumbs` | breadcrumb | 1 | [220.59, 86.5, 117.36, 27] | DEMO GAME |
| `shared.bar` | action.bar | 1 | [80, 980, 1760, 40] |  |
| `shared.bar.prompt[*]` | action.prompt | 2 | [1561.56, 980, 134.41, 40] |  |

## 4. Assets and provenance

No asset file is shown in these states.

## 5. Open lint findings

- No finding in these states.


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

Registry revision 1. Style values of the default state: 20 on a token, 26 raw (off token).

| Element ID | Property | Value | Token |
|---|---|---|---|
| `menu.panel` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `menu.panel` | backgroundColor | `rgb(31, 36, 44)` | `color.gray.3` |
| `menu.panel` | fontSize | `16px` | **raw** |
| `menu.panel` | borderRadius | `6px` | `radius.6` |
| `menu.panel` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `menu.item[*]` | color | `rgb(11, 17, 23)` | `color.black.2` |
| `menu.item[*]` | backgroundColor | `rgb(63, 167, 214)` | `color.blue.3` |
| `menu.item[*]` | fontSize | `26px` | **raw** |
| `menu.item[*]` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `menu.news` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `menu.news` | backgroundColor | `rgb(31, 36, 44)` | `color.gray.3` |
| `menu.news` | fontSize | `16px` | **raw** |
| `menu.news` | borderRadius | `6px` | `radius.6` |
| `menu.news` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `menu.news.title` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `menu.news.title` | fontSize | `40px` | **raw** |
| `menu.news.title` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `menu.news.text` | color | `rgb(169, 177, 188)` | `color.gray.7` |
| `menu.news.text` | fontSize | `26px` | **raw** |
| `menu.news.text` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `menu.news.card` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `menu.news.card` | backgroundColor | `rgb(42, 49, 59)` | `color.blue.1` |
| `menu.news.card` | fontSize | `16px` | **raw** |
| `menu.news.card` | borderRadius | `6px` | `radius.6` |
| `menu.news.card` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `menu.meta.build` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `menu.meta.build` | fontSize | `20px` | **raw** |
| `menu.meta.build` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `menu.meta.region` | color | `rgb(169, 177, 188)` | `color.gray.7` |
| `menu.meta.region` | fontSize | `20px` | **raw** |
| `menu.meta.region` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `shared.header` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `shared.header` | fontSize | `16px` | **raw** |
| `shared.header` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `shared.title` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `shared.title` | fontSize | `40px` | **raw** |
| `shared.title` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `shared.crumbs` | color | `rgb(169, 177, 188)` | `color.gray.7` |
| `shared.crumbs` | fontSize | `20px` | **raw** |
| `shared.crumbs` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `shared.bar` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `shared.bar` | fontSize | `16px` | **raw** |
| `shared.bar` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `shared.bar.prompt[*]` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `shared.bar.prompt[*]` | fontSize | `20px` | **raw** |
| `shared.bar.prompt[*]` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
