---
section: Fixed
commits:
  - fix(runtime): invalidate scene preparation when its asset service is replaced
---
**A rebuilt runtime asset service refreshes preloaded scenes.** Scene switches read from the current service even when the asset manifest and remote root are unchanged.
