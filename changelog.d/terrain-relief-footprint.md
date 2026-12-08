---
section: Fixed
commits:
  - fix(terrain): fade relief by the longest pixel footprint axis
---
**Distant terrain relief keeps its lighting as the camera rolls.** Relief fades according to the longest direction a pixel covers on the ground, which suppresses bright and dark streaks in grazing views.
