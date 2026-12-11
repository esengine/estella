---
section: Fixed
commits:
  - fix(render): encode custom sky radiance in gamma projects
---
**Custom skies retain their intended brightness and hue in gamma projects.** Sky shaders receive the sun’s linear colour, and additive sky effects combine their light before encoding the visible sky. The surface coverage stays separate for fog.
