---
section: Fixed
commits:
  - fix(animation): redraw timeline property tracks on demand
---
**Timeline property tracks refresh the picture with Render on Demand enabled.** Playback, nested property clips and paused seeks show the sampled pose without waiting for input.
