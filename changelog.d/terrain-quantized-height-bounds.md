---
section: Fixed
commits:
  - fix(render): bound flat terrain by its decoded page heights
---
**Flat terrain stays visible when quantized heights move it into view.** Flat terrain and planets now use the same height encoding and compute page bounds from the heights the GPU draws.
