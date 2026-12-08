---
section: Fixed
commits:
  - fix(terrain): refresh the worker's ground normal encoding
---
**Terrain pages built in the background use the same normal encoding as the renderer.** This keeps low-angle lighting consistent on terrain and planets when pages come from the planning worker.
