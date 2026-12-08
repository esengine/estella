---
section: Fixed
commits:
  - fix(terrain): test cached page sharpness along its shortest pixel axis
---
**Tilted perspective views keep terrain layer detail at the virtual texture boundary.** The page sharpness threshold measures the shortest direction a pixel covers in the atlas, so a camera roll can no longer make an undersampled page look safe to use.
