---
section: Fixed
commits:
  - fix(terrain): remove page tracing from normal rendering
---
**Terrain rendering uses its intended paint atlas layout again.** Temporary tracing no longer scans paint bytes on upload or retains page and draw records during terrain streaming.
