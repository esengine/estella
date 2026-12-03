---
section: Fixed
commits:
  - fix(terrain): isolate page requests across edits and worker changes
---
**Terrain edits refresh pages while older requests finish.** Outdated results and failures are ignored, and local paging can continue when outdated work fills the worker queue.
