---
section: Fixed
commits:
  - "fix(modeling): a wire contact sheet draws the polygon edges of smooth surfaces - it drew none on a head or any rounded shape, where the net is what was asked for"
---
**A wire contact sheet shows the polygon edges of smooth surfaces.** `model_views` with `wire` drew no edge on a smooth
face, so the net of a head, a body or any rounded part never showed; it now draws every polygon edge, on top of the
shading.
