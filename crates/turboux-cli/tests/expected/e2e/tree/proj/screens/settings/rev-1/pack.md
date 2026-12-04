# Work pack: settings, revision 1

## 1. Scope

- Project: Live demo.
- Screen: `settings`. Revision 1, frozen DATE.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: TOOL.
- Files: `contract.json` (the measured contract), one PNG per state, this pack.
- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.
- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.

## 2. States

| State | Title | State key | Picture | Elements with no ID |
|---|---|---|---|---|
| `settings.main` | Settings | `settings` | [settings.main.png](settings.main.png) | 1 |
| `settings.music.changed` | Settings, music volume raised | `settings` | [settings.music.changed.png](settings.music.changed.png) | 1 |
| `settings.reset.focus` | Settings, focus on Reset | `settings` | [settings.reset.focus.png](settings.reset.focus.png) | 1 |
| `fr.settings.main` | FR: Settings | `settings` | [fr.settings.main.png](fr.settings.main.png) | 1 |
| `reset.main` | Reset confirm | `settings/reset` | [reset.main.png](reset.main.png) | 2 |

![settings.main](settings.main.png)

## 3. Elements (rectangle in the default state `settings.main`)

| ID | Component | Count | Rectangle | Text |
|---|---|---|---|---|
| `settings.panel` | panel | 1 | [80, 180, 1760, 760] |  |
| `settings.row[*]` | option.row | 5 | [80, 220, 1760, 88] |  |
| `settings.reset` | button | 1 | [120, 598.5, 163.53, 35] | Reset settings |
| `shared.header` | header | 1 | [80, 60, 1760, 80] |  |
| `shared.title` | title | 1 | [80, 73.5, 159.53, 53] | Settings |
| `shared.crumbs` | breadcrumb | 1 | [263.53, 86.5, 143.42, 27] | Home / Settings |
| `shared.bar` | action.bar | 1 | [80, 980, 1760, 40] |  |
| `shared.bar.prompt[*]` | action.prompt | 3 | [1351.33, 980, 167.44, 40] |  |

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
| `key-left-key-right` | - | - | Key_Left+Key_Right | `settings.main`, `settings.music.changed`, `settings.reset.focus` | measured |
| `key-enter` | - | - | Key_Enter | 4 states | measured |
| `key-esc` | - | - | Key_Esc | 4 states | measured |

## 9. Focus

- On open: not written.
- After back: not written.

## 10. Bindings

No binding file (`bindings/unreal.json`).

## 11. Tokens

Registry revision 1. Style values of the default state: 11 on a token, 16 raw (off token).

| Element ID | Property | Value | Token |
|---|---|---|---|
| `settings.panel` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `settings.panel` | backgroundColor | `rgb(31, 36, 44)` | `color.gray.3` |
| `settings.panel` | fontSize | `16px` | **raw** |
| `settings.panel` | borderRadius | `6px` | `radius.6` |
| `settings.panel` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `settings.row[*]` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `settings.row[*]` | backgroundColor | `rgb(42, 49, 59)` | `color.blue.1` |
| `settings.row[*]` | fontSize | `26px` | **raw** |
| `settings.row[*]` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `settings.reset` | color | `rgb(214, 90, 74)` | `color.red.1` |
| `settings.reset` | fontSize | `26px` | **raw** |
| `settings.reset` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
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
