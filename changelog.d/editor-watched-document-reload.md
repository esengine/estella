---
section: Fixed
commits:
  - fix(editor): reconcile open documents after directory changes
---
**Open documents notice directory changes and watcher overflow.** Scenes, prefabs, and asset editors recheck their files after those events. Unchanged files leave unsaved edits in place, and a delayed read from a previous opening or project is ignored.
