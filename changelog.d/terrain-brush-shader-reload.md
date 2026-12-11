---
section: Fixed
commits:
  - fix(terrain): refresh the brush preview when its shader reloads
---
**The terrain brush preview follows material shader reloads.** Replacing the shader under the pointer refreshes the projected brush immediately and keeps clipping to the active paint selection when the replacement supports it.
