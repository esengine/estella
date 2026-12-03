---
section: Fixed
commits:
  - fix(terrain): avoid duplicate page work when workers fall back
---
**Terrain streaming keeps worker and main-thread page requests from duplicating work.** The scheduler reuses page priorities and skips sorting while every worker slot is occupied.
