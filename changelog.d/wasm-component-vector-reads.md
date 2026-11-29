---
section: Fixed
commits:
  - fix(ecs): release temporary WASM component lists after failed reads
---
**Reading built-in component lists releases temporary WASM vectors even when a read fails.** Joint lists, child lists, and morph weights also read faster by fetching each vector's length once.
