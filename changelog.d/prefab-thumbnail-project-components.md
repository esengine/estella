---
section: Fixed
commits:
  - fix(editor): prefab thumbnails leave project components out of their world
  - docs(skills): say what the editor does with a project's own components
---
**Prefab thumbnails no longer log "Unknown component type" for a project's own components.** The editor reads a project component's fields but never runs project code, and the thumbnail loaded every component of the prefab anyway, so each one was refused once per entity whenever the Content Browser drew it. It read as a broken registration. The thumbnail now leaves those components out, as Prefab Mode and the scene view always have. The debugging guide for agents says what the editor does with project components and why a prefab built by them at run time shows its content only in Play.
