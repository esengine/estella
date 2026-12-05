---
section: Fixed
commits:
  - fix(terrain): resample layer colours in linear light
---
**Resized terrain textures keep the brightness of their original colours.** Ground and planet layers blend colour texels in linear light when packing different texture sizes, so bright details no longer gain dark fringes from the resize.
