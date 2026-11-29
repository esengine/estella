---
section: Fixed
commits:
  - fix(ecs): reconcile children after attachment and destruction
---
**Keep child lists accurate when an entity is destroyed.** The hierarchy restores a stale or missing `Children` component from the surviving links. Wide sibling lists reuse a contiguous snapshot to reduce the cost of repeated attachment and reorder operations.
