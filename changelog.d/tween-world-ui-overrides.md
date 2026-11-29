---
section: Fixed
commits:
  - fix(animation): isolate UI tween overrides per world
---
**UI tweens release their axis correctly when multiple worlds update.** An editor preview or another running world can update between scene frames without leaving the scene's controls stuck at their tween endpoints.
