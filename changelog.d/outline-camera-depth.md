---
section: Fixed
commits:
  - fix(render): share depth silhouette detection across outline effects
---
**Depth Outline and Edge Outline keep distant silhouettes visible.** Both effects detect depth steps on the foreground side, including between surfaces of the same colour, and preserve logarithmic depth for distant terrain and water.
