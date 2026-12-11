---
section: Fixed
commits:
  - fix(render): report rejected texture subregion uploads
---
**Terrain atlas retries can detect rejected texture writes.** Native and WebAssembly uploads now report when the engine refuses a subregion, so the terrain can keep the current draw until the new data is accepted.
