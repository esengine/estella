---
section: Fixed
commits:
  - fix(tilemap): clear layer state at entity despawn
---
**Despawning a tile layer clears its runtime state immediately.** The runtime releases collision bookkeeping and queued tileset references, including for imported layers removed before their first update.
