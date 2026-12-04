# Work pack: reset, revision 1

## 1. Scope

- Project: Live demo.
- Screen: `reset`. Revision 1, frozen DATE.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: TOOL.
- Files: `contract.json` (the measured contract), one PNG per state, this pack.
- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.
- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.

## 2. States

| State | Title | State key | Picture | Elements with no ID |
|---|---|---|---|---|
| `reset.main` | Reset confirm | `settings/reset` | [reset.main.png](reset.main.png) | 2 |

![reset.main](reset.main.png)

## 3. Elements (rectangle in the default state `reset.main`)

| ID | Component | Count | Rectangle | Text |
|---|---|---|---|---|
| `reset.popup` | popup | 1 | [640, 340, 640, 400] |  |
| `reset.title` | title | 1 | [690, 390, 540, 53] | Reset settings? |
| `reset.text` | text | 1 | [690, 467, 540, 135] | All settings go back to their default va |
| `reset.yes` | button | 1 | [690, 626, 258, 64] | Yes |
| `reset.no` | button | 1 | [972, 626, 258, 64] | No |
| `shared.header` | header | 1 | [80, 60, 1760, 80] |  |
| `shared.title` | title | 1 | [80, 73.5, 159.53, 53] | Settings |
| `shared.crumbs` | breadcrumb | 1 | [263.53, 86.5, 143.42, 27] | Home / Settings |
| `shared.bar` | action.bar | 1 | [80, 980, 1760, 40] |  |
| `shared.bar.prompt[*]` | action.prompt | 2 | [1522.88, 980, 152.7, 40] |  |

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
| `key-enter` | - | - | Key_Enter | `reset.main` | measured |
| `key-esc` | - | - | Key_Esc | `reset.main` | measured |

## 9. Focus

- On open: not written.
- After back: not written.

## 10. Bindings

No binding file (`bindings/unreal.json`).

## 11. Tokens

Registry revision 1. Style values of the default state: 16 on a token, 20 raw (off token).

| Element ID | Property | Value | Token |
|---|---|---|---|
| `reset.popup` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `reset.popup` | backgroundColor | `rgb(31, 36, 44)` | `color.gray.3` |
| `reset.popup` | fontSize | `16px` | **raw** |
| `reset.popup` | borderRadius | `6px` | `radius.6` |
| `reset.popup` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `reset.title` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `reset.title` | fontSize | `40px` | **raw** |
| `reset.title` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `reset.text` | color | `rgb(169, 177, 188)` | `color.gray.7` |
| `reset.text` | fontSize | `26px` | **raw** |
| `reset.text` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `reset.yes` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `reset.yes` | backgroundColor | `rgb(42, 49, 59)` | `color.blue.1` |
| `reset.yes` | fontSize | `26px` | **raw** |
| `reset.yes` | borderRadius | `6px` | `radius.6` |
| `reset.yes` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `reset.no` | color | `rgb(11, 17, 23)` | `color.black.2` |
| `reset.no` | backgroundColor | `rgb(63, 167, 214)` | `color.blue.3` |
| `reset.no` | fontSize | `26px` | **raw** |
| `reset.no` | borderRadius | `6px` | `radius.6` |
| `reset.no` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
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
