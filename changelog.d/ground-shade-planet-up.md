---
section: Fixed
commits:
  - "fix(render): Shaded Side Bounce Loss takes a planet's up, not the world's - away from the pole a face turned from the sun lost the bounce of a ground at the wrong side, and a planet's flanks were lit as if sideways"
---
**Shaded Side Bounce Loss works anywhere on a planet.** The Sky Atmosphere setting that takes the ground's bounce off faces turned from the sun assumed the ground was level with the world's +Y. Away from a planet's pole that is no longer down, so faces were darkened by the wrong side of the sky and the sun's side was judged across the wrong plane. It now uses the planet's up where the camera stands, and the light from below is worked out once per sky instead of in every pixel.
