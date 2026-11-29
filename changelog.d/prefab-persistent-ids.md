---
section: Fixed
commits:
  - fix(world): reserve persistent IDs during cell prefab expansion
---
**Streamed prefabs leave persistent entity IDs available for cross-scene links.** Cell preparation reserves the IDs declared by the world manifest even when the target entities are temporarily unavailable.
