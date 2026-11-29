---
section: Fixed
commits:
  - fix(picking): rank depth-layer hits along the camera ray
---
**Depth-layer selection follows the camera when the scene is viewed from the side.** The viewport and Play Inspect rank overlapping depth-layer hits by their distance along the pointer ray, so orbiting to the other side changes which surface is selected first.
