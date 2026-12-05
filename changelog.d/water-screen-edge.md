---
section: Fixed
commits:
  - fix(render): sample water receivers at the screen edge
---
**Shallow water keeps its colour at the edge of wide views.** Flat water and planet seas read the projected pixel's scene copy, preserving the distinction between a shallow bottom and adjacent open water.
