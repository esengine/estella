---
section: Fixed
commits:
  - fix(export): honor excluded engine modules in bundled scripts
---
**Mini-game and playable exports honor engine module exclusions.** When a project script imports an excluded module, the export names the conflict and fails, matching Web export.
