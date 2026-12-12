---
section: Fixed
commits:
  - fix(editor): keep terrain material edits made during a save
---
**Terrain material edits made during a save stay pending.** Completing an earlier write leaves newer edits available to save. The physical material's footstep dropdown also aligns with the other fields in a narrow inspector.
