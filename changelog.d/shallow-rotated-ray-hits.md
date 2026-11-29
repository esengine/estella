---
section: Fixed
commits:
  - fix(picking): keep shallow ray directions through box transforms
---
**Long pick rays can select rotated and sheared objects accurately.** The hit test allows for rounding in the box’s transformed axes and preserves small direction components that carry the ray into or out of the bounds.
