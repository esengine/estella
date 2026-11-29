---
section: Fixed
commits:
  - fix(export): normalize project scene paths before registration
  - fix(editor): keep canonical paths for project scenes
---
**Play and exports agree on scene paths that include relative directory segments.** The editor remembers the canonical scene path, and export exclusions and profiles match the same scene even when the manifest spells its path differently.
