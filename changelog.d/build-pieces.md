---
section: Fixed
commits:
  - fix(editor): show and watch authored build folders under assets
  - fix(assets): include authored build folders in scans and exports
---
**Folders named `build` under `assets` now appear in the Content Browser and ship with the game.** A building kit in `assets/build` used to disappear from searches, file watching and exports. Project build output, dependencies and folders excluded by the project stay out of the asset registry.
