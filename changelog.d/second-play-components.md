---
section: Fixed
commits:
  - fix(play): a game keeps the components of every engine module its scripts import on the second Play - the registry was cleared between Plays and a module already loaded did not declare them again, so building pieces could not be set down until the editor was restarted, and an edit to a script restarted the game instead of keeping it
  - fix(play): the components of an engine module that only a project's scripts import count as the engine's - clearing the project's components took them away for good
---
**A game plays the same the second time when only its scripts import an engine module.** Pressing Play again without restarting the editor lost the components of any module the scene itself does not need, such as `BuildPiece` from `esengine/gameplay`, and a prefab that carries one came up without it. They now stay, and editing a script in such a game while it runs keeps the running World where it used to restart it.
