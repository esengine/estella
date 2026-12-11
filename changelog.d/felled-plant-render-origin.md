---
section: Fixed
commits:
  - fix(foliage): keep fallen plant visuals at their original foot
---
**Felled plants keep their footing in large worlds.** With render-origin rebasing enabled, the falling mesh starts at the standing plant's foot and sinks smoothly even at high altitude or after its placement cell unloads.
