---
section: Fixed
commits:
  - fix(ui): preserve shallow directions in native mesh picking
---
**Shallow rays can pick meshes within the camera's depth range.** Native hit testing preserves shallow ray directions through rotated and mirrored bounds.
