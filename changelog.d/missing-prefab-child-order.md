---
section: Fixed
commits:
  - fix(editor): preserve edited child order for unavailable prefabs
---
**Scenes keep child order edits made while a prefab is missing.** Reordering or removing children attached to a missing prefab now carries through saving and Play when the source becomes available again.
