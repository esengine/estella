---
section: Fixed
commits:
  - fix(terrain): retry retained planet pages after graphics recovery
---
**Planets retry their coarse terrain after graphics recovery.** If a cached page upload is rejected, the planet retries the remaining pages and finishes restoring its visible atlas before resizing it.
