---
section: Fixed
commits:
  - fix(editor): recover root file changes after watcher overflow
---
**The editor recovers root file changes when file notifications lose their names.** Changes to the project manifest and scenes stored at the project root now reach the same refresh path as changes inside watched subdirectories.
