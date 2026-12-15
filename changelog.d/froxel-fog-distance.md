---
section: Fixed
commits:
  - fix(render): preserve froxel fog lighting far from the world origin
---
**Local lights in volumetric fog stay smooth far from the world origin.** Moving the camera, a light and the scene together could split the haze into bands. Froxel fog now calculates the light direction and the path through the fog relative to the camera.
