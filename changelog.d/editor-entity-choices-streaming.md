---
section: Changed
commits:
  - perf(editor): keep entity choices through preview and cell changes
---
**Entity reference dropdowns stay ready while preview worlds rebuild or cells stream.** The choices come from the authoring scene, including unloaded entities, and reuse the same index when only runtime bindings change.
