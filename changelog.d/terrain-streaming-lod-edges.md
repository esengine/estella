---
section: Fixed
commits:
  - fix(terrain): join terrain edges while pages are streaming
---
**Terrain keeps its ridges connected while detail loads.** When one side of an edge still uses a coarse height page, the finer side can temporarily use a resident parent page that joins it. The finer geometry returns as soon as the neighbouring pages arrive.
