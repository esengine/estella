---
section: Changed
commits:
  - perf(picking): find the first depth-layer hit in one pass
---
**Selecting the front object is faster in densely overlapping depth layers.** A click finds the nearest depth hit in one pass when all hits are on depth layers. Cycling through objects still returns the complete ordered stack.
