---
section: Fixed
commits:
  - fix(render): separate mesh outline and blend program variants
---
**Outlined meshes and Multiply materials can share a shader.** Blended meshes keep their own colour and opacity when another mesh uses the same shader for an outline.
