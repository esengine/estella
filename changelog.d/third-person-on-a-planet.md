---
section: Added
commits:
  - feat(gameplay): a third-person character and its camera on a planet - the stick, the heading, the root-motion drive, the lock and the camera's orbit are worked out in the frame that stands along the planet's up where the character is, and turned out into the world
---
**Third person on a planet.** A **Third Person Controller** and its **Third Person Camera** now work on a planet that pulls. The character stands along the planet's up and turns to face where it goes about that up. Its animation's root motion and its lock-on are measured along the ground there. The camera orbits behind it with the planet's up as its up, so the horizon stays level wherever on the sphere the player is. With a *Swim Speed* set, it swims in the planet's sea too. On a flat world nothing changes.
