---
section: Fixed
commits:
  - fix(terrain): retry the initial planet draw after graphics recovery
---
**A planet recovers when its first terrain atlas cannot be allocated.** The renderer releases the incomplete draw and tries again after graphics recovery or a terrain atlas size change, so the planet can appear without reopening the scene.
