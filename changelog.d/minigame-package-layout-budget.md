---
section: Fixed
commits:
  - fix(export): weigh mini-game budgets from their staged package layout
---
**Mini-game budgets now match the files staged for upload.** Retained remote assets count toward the main package, and only declared subpackages are measured separately. The same rule applies to built-in and project-defined mini-game targets.
