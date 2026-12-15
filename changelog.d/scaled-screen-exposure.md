---
section: Fixed
commits:
  - fix(render): preserve sky coverage through screen exposure at reduced resolution
---
**Screen exposure keeps backlit edges smooth at reduced render resolution.** With a single full-screen camera and a separate sky layer, an exposure-only linear colour grade now preserves partial coverage through the output curve. Bright sky no longer washes out the edge of a dark silhouette.
