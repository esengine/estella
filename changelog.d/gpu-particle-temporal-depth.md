---
section: Fixed
commits:
  - fix(render): align GPU particle collisions with temporal scene depth
---
**GPU particle depth collisions follow the camera sample used by temporal anti-aliasing.** Thin silhouettes no longer shift relative to the particle collision lookup when the camera jitters between frames.
