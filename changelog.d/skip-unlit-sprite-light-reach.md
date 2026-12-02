---
section: Changed
commits:
  - perf(render): skip light reach for built-in unlit sprite materials
---
**Sprites using the built-in unlit shader skip light coverage calculations.** Materials used for blend or depth state no longer make these sprites check every light during collection.
