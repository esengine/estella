---
section: Fixed
commits:
  - fix(scene): omit generated landscape meshes from snapshots
---
**Scene snapshots keep the sources of foliage, planets, and water.** The engine omits their generated draw entities and rebuilds them on load, avoiding duplicate renderers and stale mesh or material handles.
