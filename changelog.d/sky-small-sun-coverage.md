---
section: Fixed
commits:
  - fix(render): integrate small sun discs over pixels
---
**Small suns keep steadier brightness at low render resolutions.** The sky integrates the solar disc across the pixel area during the transition from subpixel to resolved, reducing flashes as the camera moves.
