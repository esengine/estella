---
section: Changed
commits:
  - perf(world): share prefab sources across far proxy cells
---
**HLOD builds reuse prefab data across cells.** Play and export expand repeated prefabs and their bases from the same loaded data. Play uses that data both to decide which cells have proxies and to build those proxies on demand.
