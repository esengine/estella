---
section: Fixed
commits:
  - fix(export): include shaders for standalone local-light fog
---
**Exported scenes keep local-light volumetric fog.** The exporter includes the lighting shader module when a scene uses Local Light Fog, even when no other effect needs that module.
