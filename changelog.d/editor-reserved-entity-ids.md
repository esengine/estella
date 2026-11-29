---
section: Fixed
commits:
  - fix(editor): reserve unresolved entity references when allocating IDs
---
**New entities no longer take IDs still named by unresolved scene links.** Creating, duplicating or pasting entities skips IDs referenced by existing UI targets, skin joints and prefab data.
