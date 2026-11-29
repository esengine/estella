---
section: Fixed
commits:
  - fix(picking): preserve shallow rays against world-aligned bounds
---
**Long, shallow pick rays respect the sides of world-aligned boxes.** A small sideways component still affects the hit, preventing missed selections and false hits in large scenes.
