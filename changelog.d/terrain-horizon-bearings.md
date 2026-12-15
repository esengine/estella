---
section: Fixed
commits:
  - fix(terrain): bake horizon shadows along world-space compass bearings
---
**Land bakes now follow the sun's compass direction on rectangular terrain.** Horizon and sky occlusion sampling accounts for the world size of each grid cell and interpolates heights along each ray. This corrects light leaking into valleys and changes masks based on sky visibility. Re-bake existing lands to refresh their maps.
