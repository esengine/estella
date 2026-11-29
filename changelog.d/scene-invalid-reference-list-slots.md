---
section: Fixed
commits:
  - fix(scene): clear malformed entity list slots before runtime binding
---
**Scene loading keeps malformed entity references from binding to the wrong object.** Invalid entries in joint, UI, and other reference lists become empty slots at the same index. Scene diagnostics identify each malformed slot.
