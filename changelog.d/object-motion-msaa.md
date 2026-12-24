---
section: Fixed
commits:
  - "fix(render): a moving mesh has its motion again in a picture with several samples a pixel"
---
**Moving objects blur again, and leave no trail under temporal anti-aliasing.** With MSAA on, which is the default, motion blur, TAA and TSR took the motion of nearly every moving mesh for that of something hidden, and followed the camera's alone: its depth was compared at the middle of the pixel with the picture's at one of its samples. What the two may differ by is worked out for each surface now, and something hidden is still left out.
