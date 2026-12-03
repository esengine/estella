---
section: Fixed
commits:
  - fix(render): apply auto exposure limits on the first frame
---
**Auto Exposure respects the current volume's limits on the first frame.** Crossing into a volume with tighter limits can no longer carry an out-of-range exposure from the previous view.
