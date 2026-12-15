---
section: Fixed
commits:
  - fix(perf): wait for mesh materials before measuring render submission
---
**The render submission benchmark now waits for meshes to use their real materials.** A stable draw count could previously come from temporary white previews while shaders compiled. The benchmark now reports a failure if the scene never settles.
