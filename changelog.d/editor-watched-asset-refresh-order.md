---
section: Fixed
commits:
  - fix(editor): serialize watched asset refreshes per project
---
**Successive file changes refresh live assets in order.** Each batch finishes its index update and live reload before the next batch starts, so previews receive the changes in order. Switching projects discards the previous project's queued changes.
