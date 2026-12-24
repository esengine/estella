---
section: Fixed
commits:
  - "fix(render): what a frame keeps for a camera goes when the camera does, and is no other camera's"
---
**Loading a scene again no longer takes more video memory each time.** With TAA, 2D global illumination or voxel global illumination on, the pictures those effects keep from frame to frame stayed behind for every camera that was ever drawn: two or three at the size of the screen each time a level was loaded or started over. They go with the camera now. In a split view with TAA, each camera also smoothed its edges with the other's last picture, so colors from one half showed along the edges in the other. Each half is now what its camera draws alone.
