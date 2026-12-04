---
section: Fixed
commits:
  - fix(render): keep sun shafts stable in sky-only views
---
**Sun shafts keep their position when the near clip plane moves.** The light-shafts pass projects the sun as a direction and treats a view with no scene depth attachment as open sky, so the effect also works without scene geometry.
