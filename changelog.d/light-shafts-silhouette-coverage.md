---
section: Fixed
commits:
  - fix(render): use resolved silhouette coverage for light shafts
---
**Multisampled silhouettes block the covered share of a light shaft.** When the sky is composited beneath opaque geometry and resolved opacity is available, thin ridges and other partial edges keep their smooth outline in the shafts.
