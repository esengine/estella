---
section: Changed
commits:
  - perf(ui): index dense sibling slots during world picking
---
**World pointer picking spends less time resolving overlaps in large sibling groups.** Sprites, rectangles and meshes still respect authored sibling order when their depth and sorting layer tie, including after reordering or replacing an entity.
