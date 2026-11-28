---
section: Fixed
commits:
  - fix(editor): refresh live instances when prefab files return
---
**Restored prefab files refresh their open scene instances.** The editor reapplies unsaved instance overrides and preserves surviving entity IDs when a watched prefab file returns.
