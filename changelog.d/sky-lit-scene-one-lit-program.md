---
section: Changed
commits:
  - "perf(render): a scene its sky lights builds its lit programs once - the sky's environment lands frames after the first, and every lit mesh was built without it for those frames and built again once it came, two seconds more on WebGL over Direct3D"
---
**A scene lit by its sky no longer hitches a second time just after it opens.** When a sky lights the scene (Light the
Scene on a Sky Atmosphere or a custom sky), its environment is captured and baked over the first few frames. Until
now, lit meshes were drawn with a program that has no environment for those frames, and once the environment arrived
every lit program was built again. In a browser on Windows, each build takes about two seconds. Lit draws now use the
program they will keep from the first frame. Until the environment lands, they bind a black stand-in that the shader
does not read, so those frames look the same as before. The `render.mesh.programsBuilt` counter reports how many stock
mesh programs have been built so far.
