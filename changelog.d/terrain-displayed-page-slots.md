---
section: Fixed
commits:
  - fix(terrain): retain atlas slots used by the visible cut
---
**Terrain keeps its displayed pages during an in-place atlas retry.** The atlas holds slots still referenced by visible patches and updates their draw parameters only after the replacement edge records arrive.
