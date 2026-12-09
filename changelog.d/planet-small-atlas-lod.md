---
section: Fixed
commits:
  - fix(planet): retain nearby terrain detail in small atlases
---
**Small planet atlases retain nearby terrain detail.** When the requested detail does not fit, the renderer keeps a complete view with the finest level the page budget allows. Close-up terrain no longer falls back to whole cube faces in this case.
