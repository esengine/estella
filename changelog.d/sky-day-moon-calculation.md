---
section: Changed
commits:
  - perf(render): skip unused moon calculations in daytime skies
---
**Daytime Sky Atmosphere frames skip the moon and its glow.** The shader still calculates the moon's direction whenever the visible moon or stars need it.
