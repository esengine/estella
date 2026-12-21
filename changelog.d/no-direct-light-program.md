---
section: Changed
commits:
  - "perf(render): under the mobile lighting a mesh no light reaches draws with a program that has no lights in it - a wall whose lights are all baked, a prop out of every lamp's radius"
---
**At Low, a mesh no light reaches costs less to draw.** Under the mobile lighting a mesh whose lights its lightmap already holds (Mobility Static), or that stands outside every lamp's radius, is now drawn with a program that has no lights in it. The picture is the same. On a small phone GPU the code costs even where it does not run: Rose Abbey with every lamp taken as baked draws a frame in 126 ms on a Mali-G51 under OpenGL ES instead of 141. A mesh a realtime light still reaches is drawn as before, so split a floor or a wall that only partly stands near a flickering lamp.
