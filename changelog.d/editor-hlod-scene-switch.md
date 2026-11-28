---
section: Fixed
commits:
  - fix(editor): scope HLOD builds and results to the current scene
---
**HLOD results follow the current scene immediately.** A build still finishing for another scene can no longer block the current scene's clusters, and matching cell names do not inherit the previous scene's build status.
