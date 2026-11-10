# Compact shell follow-up

All four supplied screenshots were inspected: heavy camera outline, blank left column, wasteful stacked bars, and macOS menu organization. This implementation uses neutral application menus, not the reference pink styling.

Source changes explicitly remove the left grid track on collapse and keep the rail Open button. The old reserved 42px toolbar row is removed. Project/Edit/View/Tools and Canvas/Edit/Play occupy one 38px row; tabs occupy 29px. Save/Export remain labeled. View holds contextual representation controls, properties, connections, arrangement and 100% zoom. The bottom capsule contains minus, percentage, plus and a Fit menu. Tab/Enter, arrow/Home/End menu traversal, outside dismissal and Escape are supported; menu key events no longer pan the canvas.

Both generic and private entries are generated from the same shell module/template. Existing project state, manual frame positions, grid factory and save/export semantics are unchanged. The screenshots may show older generated variants; source inspection cannot certify which binary was shown. Browser acceptance is pending. Check collapse/reopen at 1200px, menus by mouse and keyboard, selected-screen mode transitions, Grid after Edit, and both entry points after owner-controlled service restart.
