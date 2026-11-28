---
section: Changed
commits:
  - perf(prefab): share linear traversal for subtree removal
---
**Large prefab subtrees are faster to remove.** Expanding an instance and applying its changes to the prefab source share a linear traversal of removed descendants. Instances with no removals skip the deletion traversal.
