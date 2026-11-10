# Persistent layer hierarchy

Screens optionally contain `groups`: stable ID, label, optional same-screen parent, hidden and locked. Top-level controls optionally reference a group with `parent`. Groups form an acyclic hierarchy; validation rejects unknown parents, cycles and ID collisions. Existing projects without groups remain valid. Geometry is always in artboard units, independent of parent groups; group bounds are derived from descendants. Paint order remains each leaf's box order. This is a persistent hierarchy, not an inferred native UMG slot tree.

The `group.edit` shared revisioned command supports create, patch, duplicate and ungroup. Grouping and ungrouping preserve action/setting references and baseline captures. Duplicate creates stable new group/control IDs while retaining semantic references; tab duplication has a separate pending implementation. Editor changes use the same undo/history boundary. Visibility hides descendant authored layers and removes them from Play focus; locking protects descendant geometry in Edit. Reference pixels remain visible and immutable.

Scene v1 includes group nodes and declares artboard coordinates. Supported import updates existing IDs and hierarchy, preserving routes; unknown nodes are reported rather than silently created. Figma's development adapter converts nested local coordinates on import/export and supports basic solid colors, text and radius. No real Figma roundtrip has been validated; images, native materials, arbitrary effects and auto-layout fidelity remain unsupported.

Focused checks cover cycle rejection, nested hidden/locked inheritance, duplicate IDs, ungroup preservation and scene geometry roundtrip. Browser interaction and visual acceptance remain pending.
