---
section: Fixed
commits:
  - fix(ecs): detach children through the shared hierarchy
---
**Removing a parent's children respects the scene hierarchy.** Web, native and editor bindings detach only direct children, preserve their descendants, and update the parent's child list once for the whole operation.
