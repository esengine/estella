---
section: Fixed
commits:
  - fix(export): discover scenes within the project content tree
  - fix(editor): find fallback scenes in subdirectories
---
**Scene discovery follows the project’s content tree.** When the remembered scene is gone, the editor can reopen a scene in a subdirectory. Exports that use the project root as their scenes folder skip scenes inside build outputs, dependencies, and internal folders.
