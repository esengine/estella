---
section: Fixed
commits:
  - "feat(aot): compiled functions take classes that extend others, WeakMaps, and variables set up as the module loads"
---
**Compiled code no longer misses a change made while the module loads through another name.** Where one module variable held an object another variable also held, a top-level statement that changed it through the second was not seen by compiled functions reading the first.
