---
section: Changed
commits:
  - perf(editor): reuse tile replacement matches across destination changes
---
**Changing the target tile updates the replacement preview faster on large layers.** The editor reuses the matching cells while the source tile, selection, and layer data stay the same.
