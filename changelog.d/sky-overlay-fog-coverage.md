---
section: Fixed
commits:
  - fix(render): preserve landscape silhouettes under fogged sky overlays
---
**Sky overlays keep distant silhouettes intact.** Stars and additive skies respect the visible sky at antialiased edges, and fog still treats the surface and sky at each edge separately.
