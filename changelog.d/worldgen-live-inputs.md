---
section: Fixed
commits:
  - fix(worldgen): refresh placed chunks when rule assets change
---
**Generated worlds refresh when their rule files or referenced assets change.** Live chunks and worker plans use the updated meshes, materials and plants without reopening the scene.
