---
section: Fixed
commits:
  - fix(worldgen): keep distant vegetation visible beyond the near chunks
---
**Distant vegetation stays visible across streaming boundaries.** Generated vegetation switches to its distant models within the range that streams the detailed plants, avoiding gaps in forests and ground cover.
