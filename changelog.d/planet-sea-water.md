---
section: Added
commits:
  - feat(water): a planet's sea is water - what floats, the camera and a swimmer find it where they find a water body: the underwater view fogs and lights under it, its surface is drawn from below, a Floating body is held up against the planet's pull, and a FirstPersonController swims in water to its chest
---
**A planet's sea is water you can go into.** Under a planet's sea the camera sees the underwater view: fog in the sea's own colour, sunlight in shafts, the surface overhead with the sky coming through a window straight above. A **Floating** body floats in it, held up against the planet's pull instead of the world's gravity. `Waters.sample` answers for it as it does for a water body, past the water bodies.

**Swimming.** A **FirstPersonController** in water up to its chest now swims, in a water body or a planet's sea. It moves where it looks, Space rises, Ctrl or C dives, and left alone it floats up to the surface. *Swim Speed* sets how fast it swims; 0 walks along the bottom as before. *Swim Chest* sets how high the chest is.
