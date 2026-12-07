---
section: Fixed
commits:
  - "fix(physics): a project that sets its 3D world out has one in a scene that holds no body yet"
---
**Bodies spawned as a scene plays fall into a 3D world.** The 3D world was started only for a scene that already held a 3D physics component, so a scene whose bodies all come later (the pieces of a `Breakable`, crates a script spawns) had none: the pieces appeared and stood where they were put, with nothing said. A project that sets its 3D world out (`features.physics.world3d`: its gravity, its units) now has one in every scene, as a project that declares 2D physics has its world.
