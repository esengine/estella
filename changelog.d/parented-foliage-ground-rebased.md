---
section: Fixed
commits:
  - fix(foliage): sample ground at the rebased field placement
---
**Parented foliage remains planted at large world coordinates.** Plant placement, colour maps and cell streaming use the field's precise world centre, so a narrow field on terrain samples the ground beneath it.
