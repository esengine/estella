---
section: Fixed
commits:
  - fix(render): preserve distant geometry through sky-aware colour passes
---
**Distant objects stay visible when grading a bright sky.** In perspective views with a very large far-to-near ratio, highlight compression and other colour passes that separate sky from geometry could switch off logarithmic depth and replace distant surfaces with sky.
