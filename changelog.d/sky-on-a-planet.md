---
section: Fixed
commits:
  - fix(render): a Sky Atmosphere on a planet is that planet's sky - its ground is the planet's sphere and it is seen from the eye's height over it; with the Earth's ground under a small planet it drew its own ground at eye level over the real one, and a camera that rose stayed at the height the effect was given, so space never came
---
**A Sky Atmosphere on a planet follows the planet.** With Planet Radius set, the sky's ground is that planet's sphere and its height is the camera's height over it, every frame. Before, a small planet's sky kept the Earth's ground: it drew a ground of its own just below eye level over the real one falling away beneath, and a camera that climbed never left the ground the effect was given, so space never came.
