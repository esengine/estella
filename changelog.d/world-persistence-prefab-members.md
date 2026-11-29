---
section: Fixed
commits:
  - fix(world): validate persistence on compact prefab children
---
**Play and export identify prefab children that incorrectly carry WorldPersistent.** The diagnostic names the prefab instance and the affected member. Removing the marker or the member from the instance clears the error.
