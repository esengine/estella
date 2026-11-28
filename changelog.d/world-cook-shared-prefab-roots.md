---
section: Changed
commits:
  - perf(world): reuse prefab root placement across export scenes
---
**Projects with multiple scenes can export faster when they share prefabs.** Each export pass reuses resolved prefab root placements across scenes and still applies each scene's instance overrides separately.
