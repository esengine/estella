---
section: Changed
commits:
  - perf(editor): keep plugin saves out of project asset refresh
---
**Saving editor plugin code reloads the affected plugin without rescanning project assets.** Asset previews and open documents avoid the unrelated refresh.
