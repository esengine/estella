---
section: Fixed
commits:
  - fix(terrain): a Planet's and a WorldGen's lengths are world units, and their defaults follow the project's units - written in metres for a project of a unit a metre, a new planet in a project of a hundred a metre (the default) was forty metres across on centimetre cells
---
**A new planet is the same size in any project.** Planet's radius, cell size, sea and collision lengths, and a generated world's ground step, are world units whose defaults follow the project's units per metre: in a project of a hundred units a metre (the default) a new planet was forty metres across on centimetre cells. A project of a unit a metre gets the same values as before.
