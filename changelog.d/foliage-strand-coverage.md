---
section: Fixed
commits:
  - fix(foliage): share strand widening coverage with the fragment shader
---
**Thin grass keeps the same coverage across the view.** The grass shader carries the coverage used to widen each blade into the colour pass, so blades in one cell keep matching width and brightness at the centre and edges of the screen.
