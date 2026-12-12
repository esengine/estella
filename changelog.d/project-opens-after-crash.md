---
section: Fixed
commits:
  - "fix(editor): a project whose scene crashed the editor opens again - the window ran out of memory on the scene it last had open, and Reload, Safe Mode and a relaunch all opened that scene again and crashed again; a crash is now held against the project, whose next open (and every Safe Mode open) starts on an empty scene with a notice to open the remembered one"
---
**A project whose scene crashed the editor can be opened again.** When the editor window ran out of memory on the scene a project last had open, Reload, Restart in Safe Mode and a fresh launch all opened that same scene and crashed again, so the project could not be reached. After a crash the project's next open now starts on an empty scene (as does every Safe Mode open), with a notice that opens the remembered scene when you choose to.
