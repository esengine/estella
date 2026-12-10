---
section: Fixed
commits:
  - fix(render): preserve atmosphere precision in script-bound camera passes
---
**Script-bound height fog matches scene volumes at large coordinates.** Camera passes preserve the authored fog base and planet coordinates when the engine uploads them, keeping fog and the sky horizon in place.
