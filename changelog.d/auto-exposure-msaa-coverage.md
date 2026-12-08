---
section: Fixed
commits:
  - fix(render): meter auto exposure by resolved surface coverage
---
**Auto Exposure meters antialiased edges by the area they cover.** It uses the exposed surface colour for each covered sample, so fine geometry has the correct influence on the exposure of the whole frame.
