---
section: Fixed
commits:
  - fix(terrain): suspend queries and collision for inactive planets
---
**Inactive planets stop colliding and pulling bodies.** Disabling a planet or its parent suspends ground queries, gravity, and collision with its rendering. Re-enabling the planet reuses its resident terrain pages. Settings that cannot produce a planet no longer leave its previous ground registered.
