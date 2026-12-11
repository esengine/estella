---
section: Fixed
commits:
  - fix(render): share the sky horizon when fog uses fallback sunlight
---
**Sunset haze respects the sky horizon without a directional light.** Height fog and light shafts use the procedural sky's horizon when they share its authored sun direction. Independently aimed effects keep their own directions.
