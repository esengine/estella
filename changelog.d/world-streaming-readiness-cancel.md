---
section: Fixed
commits:
  - fix(scene): cancel render readiness when its registry disconnects
---
**Pending render readiness no longer holds up a world manifest change after a registry disconnect.** SceneManager tracks readiness-only requests even when a scene has no asset preparation, so an old renderer response can settle without delaying or changing the new world.
