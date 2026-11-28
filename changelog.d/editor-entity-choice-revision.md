---
section: Changed
commits:
  - perf(editor): keep entity picker choices across unrelated scene edits
---
**Entity reference dropdowns reuse their choices after unrelated scene edits.** Adding or removing a component, hiding an entity or changing its lock state no longer rebuilds the list. Names, hierarchy, order and membership still update as you edit the scene.
