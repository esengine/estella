---
section: Fixed
commits:
  - fix(render): keep starfield detail stable through camera roll
---
**Starfield detail stays stable near the edge of a wide view.** Custom skies and the Starfield effect measure the full angular area of a pixel, so rolling the camera no longer changes the apparent size of stars or the softness of the sun disc.
