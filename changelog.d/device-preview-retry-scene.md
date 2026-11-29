---
section: Fixed
commits:
  - fix(editor): reload pending scene changes after a failed device preview build
---
**Device preview catches up on scene changes after a failed build.** When a scene and a script change together, fixing a script error reloads the new scene. Compatible script edits can still hot reload on their own.
