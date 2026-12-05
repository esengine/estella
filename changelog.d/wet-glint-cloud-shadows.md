---
section: Fixed
commits:
  - fix(render): share cloud shadows with wet reflections
---
**Wet reflections dim as cloud shadows pass over them.** Direct sunlight reflected by a wet surface now uses the same cloud-shadow lookup as the surface underneath.
