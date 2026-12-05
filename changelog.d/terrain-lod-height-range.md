---
section: Fixed
commits:
  - fix(terrain): use the selected height range for mesh lod transitions
---
**Terrain mesh transitions respect the height range used to select each patch.** Flat terrain and planets keep the selected fine geometry in valleys and on low ground instead of merging vertices too early.
