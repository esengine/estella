---
section: Fixed
commits:
  - fix(terrain): retry refused layer textures after device recovery
---
**Terrain and planets retry their layer textures after graphics device recovery.** If the old device refused the pack, the rebuilt device can load it, and the result appears even with a stationary camera in on-demand mode.
