---
section: Fixed
commits:
  - fix(inspector): preserve individual lists when editing shared entity slots
---
**Editing a shared entity slot preserves the other entries on each selected object.** Details shows which individual slots differ, matches named timeline bindings by name, and records the changes as one undo step.
