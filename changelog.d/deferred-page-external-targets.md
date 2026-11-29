---
section: Fixed
commits:
  - fix(runtime): preserve external links when publishing deferred prefab pages
---
**Deferred UI pages retain links to entities outside their scene.** Runtime scene publication passes external bindings to deferred prefabs, so pages can use live persistent targets when they open.
