---
section: Fixed
commits:
  - fix(render): recover fog depth at diagonal silhouette corners
---
**Thin diagonal silhouettes keep their fog at multisampled corners.** When a partially covered pixel resolves to sky depth, the fog effects can use matching geometry across the corner if the four edge neighbours cannot supply a depth.
