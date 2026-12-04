---
section: Fixed
commits:
  - fix(ecs): preserve arrays in shared field writes
---
**Editing an entire list preserves its values and order.** Shared field writes keep arrays intact when replacing a post-effect list or editing controller pages, including when a list is cleared.
