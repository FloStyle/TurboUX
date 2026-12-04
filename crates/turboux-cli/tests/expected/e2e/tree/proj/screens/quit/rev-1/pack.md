# Work pack: quit, revision 1

## 1. Scope

- Project: Live demo.
- Screen: `quit`. Revision 1, frozen DATE.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: TOOL.
- Files: `contract.json` (the measured contract), one PNG per state, this pack.
- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.
- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.

## 2. States

| State | Title | State key | Picture | Elements with no ID |
|---|---|---|---|---|
| `quit.main` | Quit confirm, focus on No | `menu/quit` | [quit.main.png](quit.main.png) | 2 |
| `quit.focus.yes` | Quit confirm, focus on Yes | `menu/quit` | [quit.focus.yes.png](quit.focus.yes.png) | 2 |

![quit.main](quit.main.png)

## 3. Elements (rectangle in the default state `quit.main`)

| ID | Component | Count | Rectangle | Text |
|---|---|---|---|---|
| `quit.popup` | popup | 1 | [640, 340, 640, 400] |  |
| `quit.title` | title | 1 | [690, 390, 540, 53] | Quit the game? |
| `quit.text` | text | 1 | [690, 467, 540, 135] | Unsaved progress on this route is lost. |
| `quit.yes` | button | 1 | [690, 626, 258, 64] | Yes |
| `quit.no` | button | 1 | [972, 626, 258, 64] | No |
| `shared.header` | header | 1 | [80, 60, 1760, 80] |  |
| `shared.title` | title | 1 | [80, 73.5, 116.59, 53] | Home |
| `shared.crumbs` | breadcrumb | 1 | [220.59, 86.5, 117.36, 27] | DEMO GAME |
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
| `key-enter` | - | - | Key_Enter | `quit.main`, `quit.focus.yes` | measured |
| `key-esc` | - | - | Key_Esc | `quit.main`, `quit.focus.yes` | measured |

## 9. Focus

- On open: not written.
- After back: not written.

## 10. Bindings

No binding file (`bindings/unreal.json`).

## 11. Tokens

Registry revision 1. Style values of the default state: 16 on a token, 20 raw (off token).

| Element ID | Property | Value | Token |
|---|---|---|---|
| `quit.popup` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `quit.popup` | backgroundColor | `rgb(31, 36, 44)` | `color.gray.3` |
| `quit.popup` | fontSize | `16px` | **raw** |
| `quit.popup` | borderRadius | `6px` | `radius.6` |
| `quit.popup` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `quit.title` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `quit.title` | fontSize | `40px` | **raw** |
| `quit.title` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `quit.text` | color | `rgb(169, 177, 188)` | `color.gray.7` |
| `quit.text` | fontSize | `26px` | **raw** |
| `quit.text` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `quit.yes` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `quit.yes` | backgroundColor | `rgb(42, 49, 59)` | `color.blue.1` |
| `quit.yes` | fontSize | `26px` | **raw** |
| `quit.yes` | borderRadius | `6px` | `radius.6` |
| `quit.yes` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `quit.no` | color | `rgb(11, 17, 23)` | `color.black.2` |
| `quit.no` | backgroundColor | `rgb(63, 167, 214)` | `color.blue.3` |
| `quit.no` | fontSize | `26px` | **raw** |
| `quit.no` | borderRadius | `6px` | `radius.6` |
| `quit.no` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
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
