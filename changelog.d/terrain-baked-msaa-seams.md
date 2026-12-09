---
section: Fixed
commits:
  - fix(terrain): prevent baked material seams with MSAA
---
**Baked terrain keeps its colour across patch boundaries with multisampling.** Edge pixels that could sample another atlas square now use the live terrain layers.
