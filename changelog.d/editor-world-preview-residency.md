---
section: Fixed
commits:
  - fix(editor): keep world residency tied to the current play session
---
**The World panel and viewport clear old streaming states when Play stops or reloads.** Both views start reading again as soon as the new world is ready, and a delayed reply from the old world can no longer replace its report.
