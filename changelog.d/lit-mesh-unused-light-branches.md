---
section: Changed
commits:
  - "perf(render): a lit mesh's GLSL program leaves out the underwater sun and the point and spot light branches when the frame has none - on a Mali-G51 those values held registers and spilled to memory for every pixel"
---
**3D scenes draw faster on WebGL and on Android's OpenGL ES backend when they have no water or no point and spot lights.** A lit mesh's program held the code for the underwater sun and for point and spot lights in every scene; on a phone GPU with few registers (a Mali-G51, a Mali-G77) the values those branches keep alive spilled to memory for every pixel even though no draw took them. The program now leaves out what the frame's lights cannot use: on a Mali-G77 the candlelit Rose Abbey example at the low level drew its scene in about half the time, and a Mali-G51 draws Lighting 3D about 10% faster. The picture is unchanged, and a scene that gains water or a point light switches to the full program the same frame.
