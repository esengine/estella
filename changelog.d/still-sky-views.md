---
section: Fixed
commits:
  - fix(render): finish still sky panoramas across multiple views
---
**Static skies in split screen.** Cameras using different settings for the same static sky no longer restart the first camera's panorama every frame. The engine now bakes each strip once and waits for the last strip to finish before showing the result.
