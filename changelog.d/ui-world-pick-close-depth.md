---
section: Fixed
commits:
  - fix(ui): preserve near-depth ordering in native world picking
---
**World-space clicks pick the closer object when hit distances are nearly equal.** Overlapping sprites and meshes use sorting layer and hierarchy to break ties when their hit distances are equal.
