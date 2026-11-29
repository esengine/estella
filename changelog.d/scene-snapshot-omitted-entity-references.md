---
section: Fixed
commits:
  - fix(scene): clear references to entities omitted from snapshots
---
**Saved scene snapshots clear references to runtime-only or despawned entities.** References to included entities still resolve on reload. Lists keep their order and retain an empty entry for each missing target.
