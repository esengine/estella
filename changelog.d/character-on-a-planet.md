---
section: Added
commits:
  - feat(physics3d): a character walks on a planet - each character controller can be given its own up and gravity (setCharacterFrame, Jolt and PhysX), the planet's where it stands; the movement mechanism moves across that up and jumps and falls along it, and a first-person player stands along it
---
**Characters walk on planets.** A **Character Controller 3D** standing on a planet that pulls (Planet *Gravity* above 0) now stands along the planet's up wherever it is on the sphere. It falls toward the planet's centre, steps up and is held to the ground along that up, and measures slopes against it. A **First Person Controller** turns its body to stand that way, walks across that up, and jumps, crouches and swims along it, so a player can walk all the way round a planet and into its sea.

The physics module has a new call for this: `setCharacterFrame`, one up direction and gravity per character, in both the Jolt and the PhysX backends. The world's gravity field is readable through `gravityAt`. On a flat world nothing changes.
