---
section: Fixed
commits:
  - fix(sky): stabilize sun glow at subpixel sizes
---
**Small suns keep a steady glow as the camera moves.** Sky Atmosphere filters undersampled sun glow over each pixel, reducing flashes of bloom in low-resolution and wide-angle views.
