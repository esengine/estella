---
section: Fixed
commits:
  - fix(render): what lies under the water is dimmed by the water above it when seen from under the surface - the light that reached a lakebed or a plant crossed its depth colour by colour, as the Water material already draws a bed seen from above (u_bedShade), so a bed no longer looks as bright as dry ground from beside it
---
**A lakebed seen from under the water is lit through the water above it.** Seen from above, the Water material already dimmed the bed by the depth of water its light came down through, red first; seen from under the surface, the bed and anything on it were as bright as dry ground. The underwater view now dims them by the same rule and the same `Bed Shade` setting, so a bed looks the same from the shore and from beside it.
