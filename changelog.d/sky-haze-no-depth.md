---
section: Fixed
commits:
  - fix(render): retain sky haze without a depth attachment
---
**Sky haze stays visible in scenes that draw no depth.** Both height fog passes now use the renderer's attachment state, so sky haze remains visible when a sky-only view can skip allocating depth.
