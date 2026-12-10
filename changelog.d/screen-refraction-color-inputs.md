---
section: Fixed
commits:
  - fix(render): retain pre-refraction colour for screen materials
---
**Screen effects can read the colour from before and after refraction.** Materials that declare both `u_sceneColor` and `u_screenColor` receive both images, including in scenes with other translucent draws.
