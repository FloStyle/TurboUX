# Contract against native layout: menu rev 2

State `menu.main`. Native file `C:\Users\user\Desktop\TurboUx_Mockups&amp;Workflows\wt\rc3b\crates\turboux-contract\tests\fixtures\native\native.json`. Bindings `C:\Users\user\Desktop\TurboUx_Mockups&amp;Workflows\wt\rc3b\crates\turboux-contract\tests\fixtures\native\bindings.json`. Tolerance 1 px.

| Element ID | Native widget | Contract rect | Native rect | Delta (x, y, w, h) | Verdict | Binding note | Native evidence |
|---|---|---|---|---|---|---|---|
| `menu.panel` | `Panel` | [80, 180, 410, 760] | [80.5, 180, 410, ?] | 0.5, 0, 0, ? | match (partial: h unknown) | n\|1 | ok \| fine |
| `menu.item[*]` | `Far` | [80, 220, 410, 72] | [0, 0, 1, 1] | -80, -220, -409, -71 | differs | - | - |
| `nope.x` | `Ghost` | - | - | - | missing in contract | - | - |

3 binding(s): 1 match, 1 differ, 0 missing in native, 1 missing in contract.

