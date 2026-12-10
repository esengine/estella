---
section: Fixed
commits:
  - fix(render): antialias coverage through FXAA
---
**FXAA smooths silhouettes when the sky is composed afterward.** Dark silhouettes lose their stair steps, and coloured edges blend without an extra fringe because FXAA filters colour and coverage together.
