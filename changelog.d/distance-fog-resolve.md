---
section: Fixed
commits:
  - fix(render): restore distance fog on multisampled silhouettes
---
**Distance fog shades partially covered silhouettes after earlier effects on WebGL2.** When the resolved depth sample comes from the sky, the fog pass matches the covered colour to a nearby surface depth and preserves the sky's share of the pixel.
