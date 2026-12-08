---
section: Fixed
commits:
  - fix(render): keep visible surfaces out of depth occlusion
---
**Keep visible surfaces from disappearing when depth occlusion is enabled.** The renderer allows for rounding between GPU depth and CPU bounds, so a surface cannot be rejected by a nearly identical depth from an earlier frame.
