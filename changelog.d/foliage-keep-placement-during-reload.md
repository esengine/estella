---
section: Fixed
commits:
  - fix(foliage): keep live placement when a map reload fails
---
**Foliage keeps its density and scale while its maps reload.** If a map is temporarily unreadable, the field keeps its last complete placement. It starts growing replacement cells once both requested maps are ready.
