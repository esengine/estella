---
section: Fixed
commits:
  - fix(assets): publish locally changed registry assets in dependency order
---
**Saving an asset refreshes its registry entry once in dependency order.** A resource reached through a changed dependency waits for its new inputs before publication, avoiding a temporary version built from stale inputs.
