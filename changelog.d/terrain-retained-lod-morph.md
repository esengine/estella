---
section: Fixed
commits:
  - fix(terrain): keep morph settings with the displayed cut
---
**Terrain holds its shape while replacement detail streams.** A retained terrain cut keeps its vertex morph settings until its replacement has stitchable edges and can be drawn.
