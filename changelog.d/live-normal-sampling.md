---
section: Fixed
commits:
  - fix(render): preserve mesh normal sampling through live texture updates
---
**Updating a texture in a running linear scene keeps mesh normals correctly lit.** A file refresh or an importer change could darken surfaces by applying sRGB decoding to direct normal maps. Colour and normal fields now follow the new sampler settings independently and share an upload again when both need linear values.
