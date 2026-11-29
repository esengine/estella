---
section: Changed
commits:
  - perf(ui): speed up repeated drawable glyph lookups
---
**Reduce CPU time when many UI labels change.** Dynamic text reuses glyph lookups by font, style and size when rebuilding label geometry from a warm atlas.
