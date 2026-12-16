---
section: Fixed
commits:
  - "fix(physics): a project that sets its 3D world out ships the 3D physics module"
---
**A project that sets its 3D physics world out in Project Settings ships the 3D physics module.** Its scenes get a 3D world even when every body is spawned by a script, and Play had it, but a Web or mini-game build left the module out and those bodies hung in the air. The export now includes it by the same rule the runtime uses. Setting only the scene unit (units per metre) does not count as asking for physics, in the build or at run time.
