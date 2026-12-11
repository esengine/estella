---
section: Fixed
commits:
  - fix(render): keep small bloom radii close to highlights
---
**Small bloom radii keep more detail around bright silhouettes.** A radius below 1 also reduces the contribution from the widest blur levels, keeping the glow concentrated around highlights such as the sun above a ridgeline.
