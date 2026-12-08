---
section: Fixed
commits:
  - fix(terrain): honor page sharpness in orthographic views
---
**Orthographic terrain views retain layer detail when zoomed in.** The virtual texture sharpness setting now switches to live layers when the cached page has too few texels for the view.
