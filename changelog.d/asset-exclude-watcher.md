---
section: Fixed
commits:
  - fix(project): normalize asset exclude paths across content readers
  - fix(editor): honor nested asset exclusions in the project watcher
---
**Excluded asset folders stay out of live reload.** The asset scanner, exporter, and editor interpret directory separators consistently. Files in excluded subdirectories stop triggering refreshes, and editing the project manifest can enable monitoring again without reopening the project.
