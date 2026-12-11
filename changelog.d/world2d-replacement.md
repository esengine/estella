---
section: Fixed
commits:
  - fix(worldgen): rebuild and isolate same-name 2D world replacements
---
**A replacement 2D world uses its new settings even when the seed stays the same.** Disposing the previous handle leaves the replacement's chunks active.
