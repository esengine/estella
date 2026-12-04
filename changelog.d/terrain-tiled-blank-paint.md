---
section: Fixed
commits:
  - fix(terrain): preserve procedural paint under blank tile weights
---
**Blank legacy terrain paint keeps the procedural material on tiled ground.** Both weight maps are normalized together, and blank samples keep their height- and slope-based paint even when detailed tiles load under an overview.
