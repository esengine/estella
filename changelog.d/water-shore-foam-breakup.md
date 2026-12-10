---
section: Fixed
commits:
  - fix(water): preserve procedural shore foam in large worlds
---
**Shore foam retains its irregular pattern far from the world origin.** The stock Water material keeps fine variation along the shore when the render origin moves, including on materials without a foam texture.
