---
section: Fixed
commits:
  - fix(minigame): enable packaged render on demand
---
**Mini-games honour render on demand.** When enabled in project settings, the game loop keeps updating while a still scene stops submitting frames after its configured settling period. The first scene's optional shader warm-up runs before render on demand starts.
