---
section: Changed
commits:
  - perf(render): scope shadow list invalidation to caster materials
---
**Water ripple updates leave unrelated shadow lists intact.** Ordinary shadow lists now follow the materials of meshes that can cast shadows. This reduces CPU work in scenes with animated water and other shadow casters.
