---
section: Fixed
commits:
  - fix(scene): share scene extension recognition across editor and export
  - fix(editor): recognize mixed-case scene extensions in preview and authoring
---
**Preview and export recognize the same scene file extensions.** Files named `.ESSCENE` or with mixed-case extensions appear in the device preview scene picker, open in browser preview, and are considered when the editor looks for a fallback scene. Their paths keep the original spelling.
