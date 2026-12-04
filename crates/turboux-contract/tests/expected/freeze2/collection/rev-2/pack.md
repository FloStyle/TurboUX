# Work pack: collection, revision 2

## 1. Scope

- Project: Live demo.
- Screen: `collection`. Revision 2, frozen 2026-01-02T03:04:05.678Z.
- Source: sha256 `41afa36656a50ddb0ca99f4f5708ed5a3201dd8b4ef18703d5d630ec3d98751f`. Tool: tux 0.1.0.
- Files: `contract.json` (the measured contract), one PNG per state, this pack, `diff.md` (changes since revision 1).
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
| `img/badges/star.svg` | ai-placeholder | - |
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

No token registry (`tokens/tokens.json`).

## 12. Changes since revision 1

See `diff.md`: 1 change(s).
