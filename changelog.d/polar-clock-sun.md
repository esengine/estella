---
section: Fixed
commits:
  - fix(render): keep the clock sun moving at polar latitudes
---
**The daytime sun follows its course at polar latitudes.** The sky disc and clock-driven directional light use the sun's local direction, so they move through the correct azimuth even at the poles.
