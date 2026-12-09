---
section: Fixed
commits:
  - fix(render): keep screen-space reflections at wide camera ranges
---
**Screen-space reflections retain precise depth in wide perspective views.** Enabling reflections no longer brings back broken patches on distant terrain or at water edges when the camera covers a very large depth range.
