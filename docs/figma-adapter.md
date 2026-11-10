# Scene/style interchange v1 and experimental Figma adapter

Canvas export writes `turboui-scene` v1: project/revision, stable screen/control IDs, geometry, hierarchy, tokens and supported material/motion metadata. No private captures are embedded. Import requires the matching project and revision; it updates matching top-level screen/control names and supported geometry/visibility/lock/order/material/motion fields. Unknown IDs, type changes, nesting and token changes are skipped with an explicit loss report before application. Navigation and immutable baseline stay in project JSON.

`adapters/figma` contains an experimental development plugin using Figma's actual frame/text APIs, not a claim that JSON/SVG alone constitutes a Figma roundtrip. Import creates editable frames/text with stable IDs in plugin data. Export selected imported frames carries supported geometry and metadata back. It loads Inter with `figma.loadFontAsync`; the adapter has no network access. Import its manifest through Figma development plugins (a Figma-assigned development plugin ID may be required). This adapter has not been run in Figma; editable roundtrip validation is outstanding.

Figma typography/fills/effects/auto-layout, arbitrary nested components, image assets and navigation are not a faithful roundtrip. Material/motion metadata is carried unchanged rather than interpreted by Figma. Do not advertise arbitrary Figma fidelity. Keep the explicit loss report and use the original project export for complete semantic backup.

Official API references consulted: https://developers.figma.com/docs/plugins/api/properties/figma-loadfontasync/ and https://developers.figma.com/docs/plugins/creating-ui/ .
