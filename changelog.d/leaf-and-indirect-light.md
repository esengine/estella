---
section: Changed
commits:
  - feat(render): light leaf surfaces and keep indirect light on its receiver
---
**Foliage can use a leaf normal and transmission map.** Leaf veins and curved edges can catch different amounts of light. Screen-space indirect light keeps the receiving surface separate from water at silhouettes, and contact shadows skip rays whose depth bias already rules out a hit.
