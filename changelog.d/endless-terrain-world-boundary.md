---
section: Fixed
commits:
  - fix(terrain): keep endless ground beyond the world-space clip limit
---
**Keep endless terrain visible far from its origin.** The built-in terrain materials and surface bake now clip only terrain with an authored boundary.
