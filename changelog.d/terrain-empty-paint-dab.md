---
section: Fixed
commits:
  - fix(terrain): keep procedural paint after empty brush dabs
---
**Zero-strength landscape brush dabs leave procedural paint in place.** On area heightfields and tiled landscapes, automatic layers can still follow later changes in height and slope after an empty stroke.
