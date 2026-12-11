---
section: Fixed
commits:
  - fix(render): filter distant shore foam breakup
---
**Distant river and lake foam stays stable.** The built-in Water material fades each procedural foam detail level as it becomes too small for a pixel, preserving coverage without the speckling of unresolved detail.
