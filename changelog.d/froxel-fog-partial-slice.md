---
section: Fixed
commits:
  - fix(render): integrate local light fog within depth slices
---
**Local light fog now blends correctly between depth slices.** Backgrounds dim according to how much fog lies in front of them, and nearby light beams contribute the corresponding amount of scattered light.
