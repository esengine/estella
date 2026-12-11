---
section: Fixed
commits:
  - fix(water): preserve underwater detail beneath reflections
---
**Shore reflections preserve the light coming through the water.** The water shader blends a screen reflection into the surface lighting before adding transmitted light, so a reflection no longer darkens the lake or river bed a second time.
