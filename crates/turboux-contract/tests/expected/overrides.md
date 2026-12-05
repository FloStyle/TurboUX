# Override records to source: Live demo

Overrides revision 3. 2 record(s).
Each record is a request for a source change. Make the change in the files below, run `tux overrides verify --records <id> --close`, then the record goes.

## o-d2ea012b: `menu.panel`

- Status: pending. Screen: menu. State: all states. Author: Ann, 2026-11-01.
- Change: width: 410px; color: #ff0000.
- Selector: `#stage .menu-panel`.
- Golden element: `div:nth-child(1)&gt;nav:nth-child(2)`, classes `panel menu-panel`, rect [80, 180, 410, 760].
- Note: wider

| Needle | Hits | First places |
|---|---|---|
| class `menu-panel` | 2 | `styles/03_screens.css:7`, `modules/02_app.js:20` |
| class `panel` | 6 | `styles/02_layout.css:10`, `modules/02_app.js:20`, `modules/02_app.js:21`, `modules/02_app.js:33` |

## o-39c575e0: `menu.news.title`

- Status: requested. Screen: menu. State: menu.main. Author: Bob, 2026-11-02.
- Change: text: "Latest news".
- Selector: `html[data-tux-key="menu"] #stage .news-title`.
- Golden element: `div:nth-child(1)&gt;section:nth-child(3)&gt;h2:nth-child(1)`, classes `news-title`, rect [570, 220, 1230, 53].

| Needle | Hits | First places |
|---|---|---|
| class `news-title` | 2 | `styles/03_screens.css:11`, `modules/02_app.js:21` |
| text `Season of Lanterns` | 1 | `modules/01_data.js:14` |
