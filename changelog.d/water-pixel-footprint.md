---
section: Fixed
commits:
  - fix(render): keep water detail filtering stable through camera roll
---
**Water detail stays steadier when the camera rolls.** Waves, ripples and rain use the longest direction of the pixel footprint on the water, including when that direction lies between the screen axes.
