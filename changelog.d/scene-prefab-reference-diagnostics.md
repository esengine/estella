---
section: Fixed
commits:
  - fix(scene): validate entity references in prefab scene deltas
---
**Scene and prefab validation finds more broken entity references.** The checks recognize legacy component names and report missing scene targets in prefab overrides and added members, using the names and field paths from the file.
