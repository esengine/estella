---
section: Fixed
commits:
  - fix(scene): retire authored origins when the world population changes
---
**Scene origin lookups ignore recycled handles from a previous world population.** Replacing a registry can reuse the same entity handles. An entity spawned at runtime in the new population no longer inherits an old scene document ID in Play preview, streaming, or world snapshots.
