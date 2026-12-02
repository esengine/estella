---
section: Fixed
commits:
  - fix(render): upload native texture arrays directly from pixel buffers
---
**Native games can upload terrain texture arrays that exceed the shared scripting heap.** The host reads the packed layer data from its source buffer, saving a temporary heap copy.
