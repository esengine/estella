---
section: Fixed
commits:
  - fix(world): keep urgent reloads prioritized after cell unload
---
**Returning to a cell while it unloads keeps its reload urgent.** Wait and Publish finish the pending removal so the cell can start loading again. Budget mode keeps removal within its frame budget and preserves priority for the next preparation.
