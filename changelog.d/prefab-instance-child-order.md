---
section: Fixed
commits:
  - fix(prefab): persist instance child order
  - fix(editor): describe prefab child order overrides
---
**Keep reordered children in linked prefabs.** Scene saves preserve sibling edits when instances are reopened or played, including nested and deferred instances. Reordering can also be applied to a prefab or inherited by a variant.
