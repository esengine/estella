---
section: Fixed
commits:
  - fix(terrain): retain culling bounds when seam uploads fail
---
**Terrain keeps its culling bounds when a seam upload fails.** Returning to the last uploaded terrain cut retains the height range of its joined edges while the new cut waits to be retried.
