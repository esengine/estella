---
section: Fixed
commits:
  - fix(terrain): extend planet material blends across matching coarse pages
---
**Planet terrain keeps colour and normal blends continuous where a fine edge crosses between neighbouring coarse pages at the same detail level.** The coarse page corners no longer interrupt the blend there.
