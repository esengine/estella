---
section: Changed
commits:
  - perf(render): reuse caster lists when shadow texture pixels change
---
**Editing a cutout texture avoids rebuilding the shadow draw lists.** A pixel upload refreshes the affected shadow tiles while reusing their existing caster records and instance buffers.
