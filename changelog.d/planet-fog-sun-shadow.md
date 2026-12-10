---
section: Fixed
commits:
  - fix(render): shade height fog behind planets
---
**Planet shadows reach into height fog.** Sunlight now scatters through the visible, sunlit part of the fog, so backlit haze respects the planet's shadow in both analytic and volumetric rendering.
