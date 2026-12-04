---
section: Fixed
commits:
  - fix(assets): track texture changes during asset preparation
---
**Tilesets and maps pick up atlas changes made during their first load.** An in-flight asset preparation now notices a change to a texture it is waiting for, so it publishes the latest image and dimensions.
