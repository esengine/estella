---
section: Fixed
commits:
  - fix(render): prepare terrain and water from the main camera
  - fix(sdk): keep the terrain plugin out of a blank mini-game package
  - fix(sdk): declare only the shared chunks the build still makes as side-effectful
---
**Terrain, planets, and water follow the main view in scenes with multiple cameras.** Their detail and streaming are prepared around the camera chosen for the picture, preventing secondary cameras from pulling nearby geometry out of the main view.
