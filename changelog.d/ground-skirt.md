---
section: Added
commits:
  - feat(terrain): soil banks round the foot of what stands in the ground - GroundSkirt lays a strip that follows a terrain or a planet round a footprint, and Ground Blend measures height away from a planet's centre
---
**A foundation meets the ground in soil instead of a ruled line.** `GroundSkirt` on an entity banks soil and a few stones round its footprint: a strip that stands against the sides, falls away and ends under the ground, following a terrain or a planet without changing it. The Ground Blend material now works anywhere on a planet, measuring height away from its centre; it took the world's +Y for up, so the band went wrong away from the pole.
