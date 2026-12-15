---
section: Fixed
commits:
  - fix(render): match baked cloud sampling to the active quality profile
---
**Baked Clouds follow the selected quality level.** The panorama now uses the same lower cloud, upper cloud and shadow sample counts as live clouds. Changing those settings rebuilds the panorama while the live sky remains visible.
