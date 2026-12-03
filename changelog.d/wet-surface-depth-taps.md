---
section: Changed
commits:
  - perf(render): skip puddle sampling on surfaces that cannot pool
---
**Wet and snowy surfaces take fewer scene-depth samples.** Rain and reflections skip basin sampling where standing water cannot contribute and share the depth value read by each basin sample. Rain only looks up rings in nearby pools while drops are falling. Snow uses a surface normal already written by the scene when available.
