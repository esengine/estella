---
section: Fixed
commits:
  - fix(render): preserve authored material values when world units change
---
**Changing world units preserves authored material values.** A value written explicitly stays in place even when it equals the old shader default. Unset components continue to follow the project's units.
