---
section: Fixed
commits:
  - fix(render): share the sky horizon when sun directions match
---
**Height fog and light shafts respect the sky's horizon when their suns line up.** A directional light and a manually aimed sun can represent the same source, so distant slopes no longer pick up that sun's glow after it sets.
