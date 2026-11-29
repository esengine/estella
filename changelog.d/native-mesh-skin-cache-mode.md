---
section: Fixed
commits:
  - fix(native): preserve mesh skin cache settings across the registry bridge
---
**Native builds honor each mesh's Skin Cache Usage setting.** Loading or editing a skinned mesh preserves the authored cache mode and the order of the joints, as on Web.
