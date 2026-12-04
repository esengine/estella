---
section: Fixed
commits:
  - fix(render): preserve scene sunlight strength in height fog
---
**Height fog follows the colour and intensity of the scene sun.** Dimming the light now softens both the analytic glow and volumetric scattering, helping preserve distant detail in backlit scenes.
