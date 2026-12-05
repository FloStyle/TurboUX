# Work pack: title, revision 2

## 1. Scope

- Project: Live demo.
- Screen: `title`. Revision 2, frozen 2026-01-02T03:04:05.678Z.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: tux 0.1.0.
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
| `title.logo` | image | 1 | [800, 296, 320, 320] |  |
| `title.name` | title | 1 | [722.05, 640, 475.91, 85] | DEMO GAME |
| `title.press` | text | 1 | [883.42, 749, 153.14, 35] | Press any key |
| `shared.bar` | action.bar | 1 | [80, 980, 1760, 40] |  |
| `shared.bar.prompt[*]` | action.prompt | 1 | [1733.33, 980, 106.67, 40] |  |

IDs of the maps that no state shows: `shared.header`, `shared.title`, `shared.crumbs`.

## 4. Assets and provenance

| Asset | Provenance | Stands for |
|---|---|---|
| `img/logo.svg` | ai-placeholder | - |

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

- Screen: `WBP_TitleScreen` (found).
- Element coverage: 1 of 5 element IDs are bound.

| Element ID | Widget | Verdict | Status | Note |
|---|---|---|---|---|
| `title.logo` | - | - | found | - |

## 11. Tokens

No token registry (`tokens/tokens.json`).

## 12. Changes since revision 1

See `diff.md`: 1 change(s).
