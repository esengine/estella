---
section: Fixed
commits:
  - fix(render): meter sky and geometry separately at mixed pixels
---
**Auto exposure keeps thin silhouettes from making a backlit scene too dark.** Where antialiasing mixes a shaded surface with bright sky, the meter weighs the light from each part separately, including after volume fog.
