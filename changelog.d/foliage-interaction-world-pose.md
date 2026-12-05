---
section: Fixed
commits:
  - fix(foliage): align plant interaction with transformed cells
---
**Transformed plants are found and felled where they are drawn.** Nearby searches, contact bending, and collision proxies now use the rendered plant's world position. Falling plants keep the field's orientation and scale as they come down.
