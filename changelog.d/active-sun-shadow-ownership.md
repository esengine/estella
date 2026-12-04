---
section: Fixed
commits:
  - fix(render): keep shadow ownership on a shining directional light
---
**A fully faded directional light gives up its shadow tiles.** Clouds and water caustics follow the same active sun as the sky and fog when a light pulses out.
