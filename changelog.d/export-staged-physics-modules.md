---
section: Fixed
commits:
  - fix(export): choose physics modules from staged documents
---
**Keep physics working when a scene is edited during export.** Web, mini-game and playable exports select the 2D and 3D solver modules using the scenes and prefabs already staged in the package.
