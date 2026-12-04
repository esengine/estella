---
section: Fixed
commits:
  - fix(terrain): isolate detail scaling between painted layers
---
**Painted terrain layers keep their own texture detail at a distance.** Changing one layer's tile size leaves areas painted with other layers intact, including their large-scale shading.
