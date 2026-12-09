---
section: Fixed
commits:
  - fix(render): blend local volume overrides from effect defaults
---
**Post-processing grades fade smoothly at volume boundaries.** A local override now blends from the active look's default when the lower-priority volume leaves that parameter unset.
