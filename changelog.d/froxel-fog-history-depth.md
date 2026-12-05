---
section: Fixed
commits:
  - fix(render): reproject local fog between depth slice centres
---
**Local light fog keeps its brightness more consistently when the camera moves.** The temporal pass now interpolates previous lighting between the actual depths of the two sample centres.
