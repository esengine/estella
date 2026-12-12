---
section: Fixed
commits:
  - fix(terrain): budget rejected page uploads
---
**Terrain streaming respects its frame budget when page uploads are rejected.** Planar and planetary terrain retry those pages behind uploads that have yet to run, so a blocked page gives the rest of the queue a turn.
