---
section: Fixed
commits:
  - fix(terrain): publish reloaded planet generators when their ground is ready
---
**Planets pick up a replacement generator without clearing the visible ground.** A live planet keeps its current terrain and ground queries while the replacement's pages load. Ground queries and generated world layouts follow the newly published terrain.
