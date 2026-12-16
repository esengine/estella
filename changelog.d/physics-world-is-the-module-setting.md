---
section: Changed
commits:
  - "fix(physics): a project that sets its 3D world out ships the 3D physics module"
  - "fix(physics): a physics world in every scene is the module setting - Include ships the module and makes the world, in Play and in every build"
  - "fix(settings): Enable physics and Enable 3D physics are the physics module rows"
---
**Whether every scene gets a physics world is one setting: the physics module set to Include.** Project Settings > Physics has Enable physics (2D) and a new Enable 3D physics; each is the same switch as its row under Build and modules > Engine Modules. Include ships the module and makes the world in every scene, for bodies only a script spawns; Auto makes one where the content uses physics. Before, a project got a 3D world in every scene whenever its 3D world settings differed from the defaults, even just the units per metre, while a Web or mini-game build left the module out, so script-spawned bodies fell in Play and hung in the air in the build. A project that relied on that now turns on Enable 3D physics. A platform's own module choice applies to that platform's package.
