---
section: Fixed
commits:
  - fix(render): preserve transparent planet seas through post-processing
---
**Transparent planetary seas retain the shallow bed and sky while post-processing sees the water surface.** Planet Sea publishes its depth and normal after colour has been blended, so Snow Cover leaves the sea clear and still covers dry land.
