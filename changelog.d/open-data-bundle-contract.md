---
section: Fixed
commits:
  - fix(minigame): share open data validation between Play and export
---
**Open data contexts report engine imports during Play and export.** Both use the same bundler to reject direct imports and dependencies that pull in `esengine`, including when the package is installed locally.
