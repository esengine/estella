---
section: Fixed
commits:
  - fix(scene): attach ancestors before descendants during load
---
**Deep hierarchies load faster and report their inherited state as they attach.** The scene loader attaches ancestors first, preserving authored sibling and entity creation order.
