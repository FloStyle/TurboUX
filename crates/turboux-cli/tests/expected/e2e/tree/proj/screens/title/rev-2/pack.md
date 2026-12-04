# Work pack: title, revision 2

## 1. Scope

- Project: Live demo.
- Screen: `title`. Revision 2, frozen DATE.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: TOOL.
- Files: `contract.json` (the measured contract), one PNG per state, this pack, `diff.md` (changes since revision 1).
- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.
- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.

## 2. States

| State | Title | State key | Picture | Elements with no ID |
|---|---|---|---|---|
| `title.main` | Title screen | `title` | [title.main.png](title.main.png) | 2 |

![title.main](title.main.png)

## 3. Elements (rectangle in the default state `title.main`)

| ID | Component | Count | Rectangle | Text |
|---|---|---|---|---|
| `title.logo` | image | 1 | [803.5, 296, 320, 320] |  (e2e) |
| `title.name` | title | 1 | [722.05, 640, 475.91, 85] | DEMO GAME |
| `title.press` | text | 1 | [883.42, 749, 153.14, 35] | Press any key |
| `shared.bar` | action.bar | 1 | [80, 980, 1760, 40] |  |
| `shared.bar.prompt[*]` | action.prompt | 1 | [1733.33, 980, 106.67, 40] |  |

IDs of the maps that no state shows: `shared.header`, `shared.title`, `shared.crumbs`.

## 4. Assets and provenance

| Asset | Provenance | Stands for |
|---|---|---|
| `img/logo.svg` | authored | - |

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
| `key-any` | - | - | Key_Any | `title.main` | measured |

## 9. Focus

- On open: not written.
- After back: not written.

## 10. Bindings

No binding file (`bindings/unreal.json`).

## 11. Tokens

Registry revision 1. Style values of the default state: 5 on a token, 10 raw (off token).

| Element ID | Property | Value | Token |
|---|---|---|---|
| `title.logo` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `title.logo` | fontSize | `16px` | **raw** |
| `title.logo` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `title.name` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `title.name` | fontSize | `64px` | **raw** |
| `title.name` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `title.press` | color | `rgb(169, 177, 188)` | `color.gray.7` |
| `title.press` | fontSize | `26px` | **raw** |
| `title.press` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `shared.bar` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `shared.bar` | fontSize | `16px` | **raw** |
| `shared.bar` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `shared.bar.prompt[*]` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `shared.bar.prompt[*]` | fontSize | `20px` | **raw** |
| `shared.bar.prompt[*]` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |

## 12. Changes since revision 1

See `diff.md`: 2 change(s).
