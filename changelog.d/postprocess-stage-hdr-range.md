---
section: Fixed
commits:
  - fix(render): preserve HDR colour through post-process stages
---
**Preserve colour in very bright graded highlights.** Post-processing stages scale over-range highlights to fit the HDR image while keeping their colour, so later effects can still bring out highlight detail.
