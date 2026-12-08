---
section: Fixed
commits:
  - fix(render): preserve the perspective eye at large clip distances
---
**Sky rendering keeps the perspective of large-world cameras.** Cameras with distant near planes retain their eye position when rendering the sky and other view-dependent effects.
