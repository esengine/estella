---
section: Fixed
commits:
  - fix(terrain): keep planet texture detail tied to each orthographic view
---
**Each orthographic view keeps its own planet texture detail.** The blend between nearby and distant texture repeats follows that view's zoom when another camera becomes responsible for selecting the terrain mesh.
