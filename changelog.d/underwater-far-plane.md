---
section: Fixed
commits:
  - fix(render): preserve underwater light at distant far planes
---
**Underwater light shafts stay visible in large worlds.** Rays aimed at open water keep a valid direction when the camera's far-plane point is at infinity.
