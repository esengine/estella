---
section: Fixed
commits:
  - fix(render): filter water reflections across the perspective pixel
---
**Smooth water keeps a steadier sun reflection when the view moves.** Near and distant water now account for each perspective pixel's angular footprint when sizing the specular lobe.
