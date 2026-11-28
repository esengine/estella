---
section: Fixed
commits:
  - fix(editor): restore saved scene views only for the matching scene
---
**Fallback scenes open with their own view.** If the last-opened scene is missing, the editor skips its saved selection, viewport camera, and loaded cells while still restoring the project workspace and available asset tabs.
