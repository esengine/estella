---
section: Fixed
commits:
  - fix(preview): keep shipping scene names in device previews
  - fix(editor): preserve the project startup scene for device preview
---
**Device previews keep the same scene names as published builds.** Previewing a draft keeps the project's startup scene available by its published name, even when the scenes have colliding names or sit outside the scenes folder.
