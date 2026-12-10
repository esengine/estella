---
section: Fixed
commits:
  - fix(render): stabilize planetary fog precision across graphics backends
---
**Planetary fog keeps its intended brightness on oblique horizons.** The camera supplies the planet anchor's radius at high precision, so graphics drivers agree on fog density and scattered sunlight in large worlds.
