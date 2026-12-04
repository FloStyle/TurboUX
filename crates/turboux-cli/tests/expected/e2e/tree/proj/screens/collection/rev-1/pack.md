# Work pack: collection, revision 1

## 1. Scope

- Project: Live demo.
- Screen: `collection`. Revision 1, frozen DATE.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: TOOL.
- Files: `contract.json` (the measured contract), one PNG per state, this pack.
- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.
- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.

## 2. States

| State | Title | State key | Picture | Elements with no ID |
|---|---|---|---|---|
| `collection.items` | Collection, Items tab | `list/items` | [collection.items.png](collection.items.png) | 1 |
| `collection.items.focus` | Collection, Items tab, focus moved | `list/items` | [collection.items.focus.png](collection.items.focus.png) | 1 |
| `collection.badges` | Collection, Badges tab | `list/badges` | [collection.badges.png](collection.badges.png) | 1 |
| `collection.records` | Collection, Records tab | `list/records` | [collection.records.png](collection.records.png) | 1 |
| `fr.collection.items` | FR: Collection, Items tab | `list/items` | [fr.collection.items.png](fr.collection.items.png) | 1 |

![collection.items](collection.items.png)

## 3. Elements (rectangle in the default state `collection.items`)

| ID | Component | Count | Rectangle | Text |
|---|---|---|---|---|
| `collection.panel` | panel | 1 | [80, 180, 1310, 760] |  |
| `collection.tabs` | tabs | 1 | [80, 180, 1310, 66] |  |
| `collection.tabs.tab[*]` | tabs.item | 3 | [120, 180, 118.77, 64] | Items |
| `collection.heading` | title | 1 | [120, 270, 1230, 35] | Items: 6 owned |
| `collection.grid` | tile.grid | 1 | [120, 325, 1230, 505] |  |
| `collection.tile[*]` | tile | 6 | [120, 325, 380, 240] |  |
| `collection.detail` | panel | 1 | [1430, 180, 410, 760] |  |
| `collection.detail.name` | title | 1 | [1470, 220, 330, 53] | Lantern Gem |
| `shared.header` | header | 1 | [80, 60, 1760, 80] |  |
| `shared.title` | title | 1 | [80, 73.5, 196.58, 53] | Collection |
| `shared.crumbs` | breadcrumb | 1 | [300.58, 86.5, 160.5, 27] | Home / Collection |
| `shared.bar` | action.bar | 1 | [80, 980, 1760, 40] |  |
| `shared.bar.prompt[*]` | action.prompt | 3 | [1380.11, 980, 138.66, 40] |  |

## 4. Assets and provenance

| Asset | Provenance | Stands for |
|---|---|---|
| `img/badges/star.svg` | unknown | - |
| `img/items/bolt.svg` | ai-placeholder | item icons |
| `img/items/gem.svg` | ai-placeholder | item icons |
| `img/items/shield.svg` | ai-placeholder | item icons |

## 5. Open lint findings

- `string.keyed`: 6

- warning `string.keyed` `fr.collection.items` "Lantern Gem" is the same in collection.items and fr.collection.items: no translation, maybe no string key
- warning `string.keyed` `fr.collection.items` "Road Shield" is the same in collection.items and fr.collection.items: no translation, maybe no string key
- warning `string.keyed` `fr.collection.items` "Spark Bolt" is the same in collection.items and fr.collection.items: no translation, maybe no string key
- warning `string.keyed` `fr.collection.items` "Night Gem" is the same in collection.items and fr.collection.items: no translation, maybe no string key
- warning `string.keyed` `fr.collection.items` "Hill Shield" is the same in collection.items and fr.collection.items: no translation, maybe no string key
- warning `string.keyed` `fr.collection.items` "Storm Bolt" is the same in collection.items and fr.collection.items: no translation, maybe no string key

## 6. Open feedback comments

No open comment on the elements of this screen.


## 7. Data

No data field is written in `screen.json`. The screen owner adds each field that the game must give.

## 8. Input

Measured intents come from the action bar of each state. Authored intents come from `screen.json`.

| Intent | Label | Gamepad | Keyboard | States | Source |
|---|---|---|---|---|---|
| `key-q-key-e` | - | - | Key_Q+Key_E | 4 states | measured |
| `key-enter` | - | - | Key_Enter | 4 states | measured |
| `key-esc` | - | - | Key_Esc | 4 states | measured |

## 9. Focus

- On open: not written.
- After back: not written.

## 10. Bindings

No binding file (`bindings/unreal.json`).

## 11. Tokens

Registry revision 1. Style values of the default state: 19 on a token, 26 raw (off token).

| Element ID | Property | Value | Token |
|---|---|---|---|
| `collection.panel` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `collection.panel` | backgroundColor | `rgb(31, 36, 44)` | `color.gray.3` |
| `collection.panel` | fontSize | `16px` | **raw** |
| `collection.panel` | borderRadius | `6px` | `radius.6` |
| `collection.panel` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `collection.tabs` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `collection.tabs` | fontSize | `16px` | **raw** |
| `collection.tabs` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `collection.tabs.tab[*]` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `collection.tabs.tab[*]` | fontSize | `26px` | **raw** |
| `collection.tabs.tab[*]` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `collection.heading` | color | `rgb(169, 177, 188)` | `color.gray.7` |
| `collection.heading` | fontSize | `26px` | **raw** |
| `collection.heading` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `collection.grid` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `collection.grid` | fontSize | `16px` | **raw** |
| `collection.grid` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `collection.tile[*]` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `collection.tile[*]` | backgroundColor | `rgb(42, 49, 59)` | `color.blue.1` |
| `collection.tile[*]` | fontSize | `20px` | **raw** |
| `collection.tile[*]` | borderRadius | `6px` | `radius.6` |
| `collection.tile[*]` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `collection.detail` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `collection.detail` | backgroundColor | `rgb(31, 36, 44)` | `color.gray.3` |
| `collection.detail` | fontSize | `16px` | **raw** |
| `collection.detail` | borderRadius | `6px` | `radius.6` |
| `collection.detail` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
| `collection.detail.name` | color | `rgb(242, 244, 247)` | `color.white.1` |
| `collection.detail.name` | fontSize | `40px` | **raw** |
| `collection.detail.name` | fontFamily | `"Segoe UI", system-ui, -apple-system, Arial, sans-serif` | **raw** |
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
