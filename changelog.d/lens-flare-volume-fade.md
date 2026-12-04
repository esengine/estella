---
section: Fixed
commits:
  - fix(render): preserve lens flare shape through volume fades
---
**Lens flare fades smoothly at post-process volume boundaries.** A single volume fades the strength while keeping the flare's shape, tint and highlight threshold. Where volumes overlap, additional ghosts fade in gradually.
