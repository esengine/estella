---
section: Fixed
commits:
  - fix(runtime): retry scene reads superseded by content updates
---
**Scene loads retry against the current content after a hot update.** A failure from a superseded resource request no longer blocks the pending scene switch or additive load.
