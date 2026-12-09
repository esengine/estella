---
section: Fixed
commits:
  - fix(render): preserve HDR highlights in scene LUT grading
---
**Scene LUT grading preserves bright colours and keeps the picture visible while a table is missing.** In linear HDR projects the effect keeps the exposure of colours above the table's range. A missing or incorrectly sized table leaves the scene colour intact.

The metadata CLI now imports lookup tables with the same data settings as the project asset scan.
