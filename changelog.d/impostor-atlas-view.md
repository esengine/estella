---
section: Fixed
commits:
  - fix(render): match impostor atlas views and colour to the source mesh
---
**Distant objects keep the correct lit face when switching to an impostor.** The atlas now uses the same row order as the renderer and skips display processing during baking, so the final image receives exposure and colour conversion once. Camera redraws also preserve transparent backgrounds during baking.
