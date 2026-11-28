---
section: Fixed
commits:
  - fix(audio): recheck source ownership after file preparation
---
**Reloaded audio stays playable when the previous load is invalidated during file preparation.** Only the current request reaches the backend decoder, so an outgoing request cannot unload the replacement buffer.
