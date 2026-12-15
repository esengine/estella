---
section: Changed
commits:
  - perf(render): share sampler lookups within each world projection pass
---
**Large worlds spend less CPU time updating materials that share textures.** Ground Blend and Model detail now check each shared texture's wrapping mode once per projection update. Changes to the sampler take effect on the next update.
