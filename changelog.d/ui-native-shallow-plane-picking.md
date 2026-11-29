---
section: Fixed
commits:
  - fix(ui): include shallow plane hits in native picking
---
**Native UI picking keeps shallow-angle hits within the visible depth range.** A flat control or sprite can be picked up to and including the far clip plane.
