---
section: Fixed
commits:
  - fix(export): read shared project settings before choosing the CLI target
---
**Command-line exports read project settings the same way the editor does.** Projects saved with a UTF-8 byte-order mark export normally, and older `native` profiles select Android. If a project has no default scene, the command first looks for `main.esscene` in its configured scenes directory.
