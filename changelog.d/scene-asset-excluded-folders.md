---
section: Fixed
commits:
  - fix(export): respect asset folder exclusions when discovering scenes
  - fix(editor): skip excluded folders when opening a fallback scene
---
**Scene discovery respects the project’s asset folder exclusions.** The editor skips excluded scenes when looking for a fallback, and exporters skip them when discovering switchable scenes. An explicitly selected export entry still has to be present in the asset index.
