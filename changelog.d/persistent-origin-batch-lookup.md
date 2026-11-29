---
section: Changed
commits:
  - perf(world): batch origin lookups for persistent entities
---
**Streamed cells resolve persistent entity links faster in large worlds.** A cell checks the active origin table once and reads the persistent scene's entity links in one pass.
