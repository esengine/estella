---
section: Fixed
commits:
  - fix(render): respect sprite coverage in Mist 2D before sky composition
---
**Mist 2D no longer paints transparent gaps when applied before the sky.** Translucent sprites receive mist in proportion to their opacity. Place Mist 2D after the sky to cover the entire scene.
