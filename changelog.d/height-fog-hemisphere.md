---
section: Fixed
commits:
  - fix(render): include the ground hemisphere in sky-lit height fog
---
**Height fog lit by the sky now picks up light from the ground hemisphere.** With a hemisphere ambient light, the fog used only the upper colour. It now averages sky and ground in the scene's lighting space, so distant terrain no longer takes on too much of the sky tint. Uniform ambient lights keep their full contribution.
