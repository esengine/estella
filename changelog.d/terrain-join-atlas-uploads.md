---
section: Fixed
commits:
  - fix(terrain): retry and limit atlas join uploads
---
**Terrain and planet LOD seams recover from interrupted atlas uploads.** The engine retries when an upload throws and limits transfers to the row range containing changes when neighbouring patches change.
