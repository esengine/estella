---
section: Fixed
commits:
  - fix(editor): keep material graph previews on the current revision
---
**Material Graph previews follow the current graph.** A late render from an older edit is ignored, and changing the preview shape while compilation is pending uses the new shader when it is ready. Opening another graph starts with its own preview and switch values.
