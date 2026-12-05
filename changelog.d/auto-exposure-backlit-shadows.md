---
section: Fixed
commits:
  - fix(render): meter dark surfaces in auto exposure
---
**Auto Exposure meters dark surfaces in backlit scenes.** Dim but visible parts of the frame count toward exposure, so a bright sky alone no longer determines the exposure when the foreground is in deep shade.
