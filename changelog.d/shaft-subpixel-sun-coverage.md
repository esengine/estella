---
section: Fixed
commits:
  - fix(render): respect subpixel sun occlusion in light shafts
---
**A ridge can fully block light shafts from a small sun.** Light shafts use the projected sun disc to sample sky coverage, so nearby open sky does not spill light across a ridge that covers the entire sun.
