---
section: Fixed
commits:
  - fix(terrain): preserve fine colour variation on large planets
---
**Fine ground colour varies smoothly on large planets.** The planet shader keeps sub-cell precision when sampling its procedural colour variation, so close views keep the authored detail when the renderer shifts its origin.
