---
section: Fixed
commits:
  - fix(render): share the horizon for matching authored sun directions
---
**Manually aimed light shafts and height fog respect the sky horizon.** When the sky and an effect use the same authored sun direction, the light shafts and sunlit haze fade as that sun sets.
