---
section: Fixed
commits:
  - fix(render): keep scene LUT sampling within each color slice
---
**Scene LUT grading keeps smooth highlights free of colored stripes.** The grading shader samples the full-resolution table and interpolates between its color slices in the same way on WebGL and WebGPU.
