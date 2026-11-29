---
section: Fixed
commits:
  - fix(streaming): retain entity origins through staggered unload
---
**Remembered entity references survive overlapping streamed-cell loads and unloads.** A cell keeps the source IDs it needs until its last unload batch finishes, even if another cell loads in between.
