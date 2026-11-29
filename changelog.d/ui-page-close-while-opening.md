---
section: Fixed
commits:
  - fix(ui): cancel page builds closed before publication
---
**Closing a UI page while it loads cancels the pending open.** Reopening the page can reuse the same prefab request.
