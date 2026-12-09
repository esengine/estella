---
section: Added
commits:
  - "feat(render): top-down 2D water - a Water 2D Top sprite material whose picture is the water's shape, its waves and rings bending the ground beneath, deeper away from the shore, with caustics, shore foam and glints, and Water2D rings where a body comes in and a wake behind one moving through"
---
**Top-down 2D water.** A sprite drawn with the new Water 2D Top material is water seen from above, shaped by its
picture. Its waves bend the ground beneath it. It gets deeper away from the shore, with caustics in the shallows, foam
along the shore and glints on the waves. The `Water2D` component rings it where a body comes in, and leaves a wake
behind one moving through it every `wakeEvery` seconds. Scripts can start a ring at a point too.
