---
section: Fixed
commits:
  - fix(render): filter lens flare at the camera border
---
**Lens flare fades smoothly where a bright source meets the camera border.** Reflected ghosts and halos blend into black across the filter footprint, removing the hard cutoff caused by sampling a clipped highlight.
