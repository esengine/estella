---
section: Fixed
commits:
  - fix(render): respect numeric shader slots when loading material textures
---
**Normal and roughness maps keep their values in linear lighting.** The runtime now reads material slots marked `texel(data)` without sRGB decoding, even for older images imported as colour. A colour slot using the same file keeps its usual appearance. Both slots retain the imported filtering and wrap modes.
