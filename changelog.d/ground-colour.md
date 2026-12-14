---
section: Added
commits:
  - feat(render): the ground under a Sky Atmosphere gives its light back in a colour - Ground Colour times Ground Albedo is what shaded faces are lit by from below, where it was grey over any ground
---
**Shade takes the colour of the ground before it.** A Sky Atmosphere that lights the scene had a grey ground, so the shaded side of a rock in a red meadow was as grey, and near black, as one on asphalt. **Ground Colour** is what the ground gives the light back in. White, the default, is as it was.
