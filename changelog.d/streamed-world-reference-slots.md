---
section: Fixed
commits:
  - fix(world): identify entity reference slots in streamed scene diagnostics
---
**Streamed-world diagnostics show the reference slot and prefab member that need attention.** Editor Play and package export use the same locations for cross-cell errors. Export also reports malformed or missing entries in reference lists as warnings.
