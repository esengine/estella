---
section: Fixed
commits:
  - fix(render): refresh planet clouds when the tangent frame changes
---
**Clouds and their light update immediately after a large camera move around a planet.** The sky and height fog now discard cloud history from the previous tangent frame.
