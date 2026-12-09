---
section: Fixed
commits:
  - fix(render): resolve volume textures in the owning app
---
**Post-processing uses the textures of the app rendering it.** An editor preview and a running game can use separate color-grading tables, cloud masks and rain textures in the same process. A scene or display LUT takes effect when it becomes available and updates when its texture is replaced or unloaded.
