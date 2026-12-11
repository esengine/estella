---
section: Fixed
commits:
  - fix(terrain): keep spline roads during incomplete asset reloads
---
**Spline roads stay visible when a mesh or material reload fails.** Existing road meshes, materials, and collision remain in place until the assets can be read again.
