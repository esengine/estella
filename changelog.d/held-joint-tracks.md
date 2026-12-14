---
section: Changed
commits:
  - perf(animation): bake held joint transforms with two keys
---
**Baked character clips keep a held joint pose in two keys.** Constant rotations and positions retain their start and end keys, so a standing pose can take over from a moving limb without a full sequence of identical samples. Moving joints keep their original sampling.
