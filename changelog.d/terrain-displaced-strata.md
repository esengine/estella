---
section: Fixed
commits:
  - fix(terrain): keep strata aligned on displaced slopes
---
**Displaced cliffs keep their rock bands aligned with and without virtual textures.** A slope whose material samples by world height uses the live layers when displacement can move those bands. Top-projected ground continues to use its baked pages.
