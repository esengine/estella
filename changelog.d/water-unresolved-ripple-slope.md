---
section: Fixed
commits:
  - fix(water): flatten wind ripples that a pixel cannot resolve
---
**Unresolved ripples no longer change distant water brightness between graphics backends.** Wind ripple layers fade as they fall below pixel resolution, so rounding in the coarsest normal-map mip does not tilt the reflection.
