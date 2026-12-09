---
section: Fixed
commits:
  - fix(terrain): align planet morphing across cube faces
---
**Planet ridges stay joined across cube faces as their mesh detail changes.** Resident patches now move shared vertices in the same direction along the face boundary, including where the two faces use opposite local axes.
