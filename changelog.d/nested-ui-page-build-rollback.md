---
section: Fixed
commits:
  - fix(ui): roll back page builds with conflicting nested IDs
---
**A nested page name conflict leaves the existing UI intact.** The failed build discards its new entities and registrations, so the page can open after the conflict is corrected.
