---
section: Fixed
commits:
  - fix(editor): preserve scene saves when workspace persistence fails
---
**Scene saves stay saved if the workspace record cannot be written.** Save, Save As, and Open Scene keep the correct document active and warn when the editor cannot remember it for the next session.
