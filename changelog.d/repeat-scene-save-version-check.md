---
section: Changed
commits:
  - perf(editor): reuse verified scene versions on repeat saves
---
**Repeatedly saving a large scene skips re-parsing verified disk contents.** The editor still reads the destination and checks the scene format again when the contents have changed.
