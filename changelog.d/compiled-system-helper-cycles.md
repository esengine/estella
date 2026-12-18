---
section: Added
commits:
  - "feat(aot): helpers a compiled system calls may call each other in a cycle"
---
**Helpers a compiled system calls may call each other in a cycle.** Two helper functions that call one another, or a helper calling one written after it, now compile for a system as they already do in a compiled module; before, a system calling either stayed interpreted. A recursive helper anywhere in a file also no longer stops every system in it from having its other helpers inlined.
