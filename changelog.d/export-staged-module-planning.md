---
section: Fixed
commits:
  - fix(export): plan SDK subsystems from staged content
---
**Keep SDK modules in sync with the exported scenes.** Exporters reuse the cook's content analysis, so a source edit during export cannot change which SDK subsystems are included for the files already staged.
