---
section: Fixed
commits:
  - fix(terrain): filter baked albedo in linear light
---
**Baked terrain preserves brightness across contrasting layers.** The renderer decodes the terrain atlas's colour before interpolating it, so transitions between bright and dark surfaces keep their intended brightness.
