---
section: Fixed
commits:
  - fix(render): preserve sky coverage through grayscale
---
**Grayscale keeps fogged silhouettes clear.** Later effects such as highlight compression retain the separate colors of the sky and the distant surface at antialiased edges, preventing bright outlines.
