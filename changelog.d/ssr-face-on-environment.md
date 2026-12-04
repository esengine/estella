---
section: Fixed
commits:
  - fix(render): retain environment reflections where screen tracing is skipped
---
**Mirrors keep their environment reflection when viewed head-on.** Screen-space reflections now use the configured sky fallback when a ray cannot be traced on screen.
