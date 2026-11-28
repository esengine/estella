---
section: Fixed
commits:
  - fix(editor): honor tile atlas changes during texture compression
---
**Changing a texture into a tile atlas keeps its original pixels even while compression is pending.** The editor discards outdated compression answers and skips queued encodes for images that now belong to a tile atlas.
