---
section: Fixed
commits:
  - fix(render): anchor snow drifts to world coordinates
---
**Snow drifts stay in place when the renderer moves its origin.** Partial cover uses deterministic noise across rendering backends. Existing scenes keep their drift size and snow settings, with a new drift pattern.
