---
section: Fixed
commits:
  - fix(terrain): bound streamed page bookkeeping and skip obsolete uploads
---
**Moving across streamed terrain uses less memory and upload bandwidth.** Terrain retains height and paint versions with their resident pages and skips uploads for worker results the current view has moved past.
