---
section: Fixed
commits:
  - fix(water): resolve underwater effects for each view
---
**Each camera now sees the underwater effect for its own position.** Split-screen cameras can be above and below the surface at the same time, and the editor's perspective viewport follows its own view of the water.
