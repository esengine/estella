---
section: Fixed
commits:
  - fix(render): a mesh shader with no vertex hook keeps no hook marker
  - fix(native): refuse to embed an SDK bundle older than the SDK sources
---
**A mesh shader with no material vertex hook no longer carries the hook's marker into the GLSL a device compiles.** The marker stayed in the shader under `#ifdef ES_MATERIAL_VERTEX` whenever a material had no vertex hook. ANGLE, behind every desktop browser, skips that block unread, but a phone's own GLES driver tokenizes skipped blocks too and refused the `@` ("Unknown character"), so on a driver that does, a mesh would not compile. It is now replaced with nothing, for WGSL as well. A native build also stops when `sdk/dist/index.native.bundled.js` is older than the SDK sources, instead of embedding the previous SDK into the host, where a game then failed on the device with an error such as "drawPolygon is not a function". Reported in esengine/estella#247.
