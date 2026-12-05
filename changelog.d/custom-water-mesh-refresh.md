---
section: Fixed
commits:
  - fix(water): refresh custom water shapes after mesh edits
---
**Editing the mesh of a custom water body updates its shoreline.** The current water stays visible while the new outline loads, and a late read of an older mesh can no longer replace it.
