---
section: Added
commits:
  - "feat(ecs): World.setPoses2D places many entities in one call into the engine"
---
**`World.setPoses2D` moves a crowd in one call.** A system that moves many entities from its own arrays (a horde, a flock, bullets) hands over the entities and three numbers each, x, y and the angle about Z, and the engine places them all at once; position z and scale are left alone and `Changed(Transform)` sees each. For 1,000 entities at a phone's CPU speed this is under 1 ms a frame, against about 5 ms through a `Mut(Transform)` query and 15 ms or more through `world.get` and `world.insert`.
