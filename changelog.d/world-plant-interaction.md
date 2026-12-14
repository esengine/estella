---
section: Fixed
commits:
  - fix(worldgen): preserve plant interactions in world rules files
---
**Plants loaded from .esworld files now keep their interaction settings.** Nearby trunks can block movement, and plants can use the same bending, harvest, felling and regrowth settings as plants registered in code. Invalid settings report the affected plant and field.
