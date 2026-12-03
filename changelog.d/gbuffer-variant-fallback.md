---
section: Fixed
commits:
  - "fix(render): a surface whose G-buffer variant is compiling draws with the variant it had"
---
**Rain no longer takes the ground, the water and the plants off the screen while its shaders compile.** Rain (and overcast, which wets the ground a little) turns on an effect that reads the G-buffer, so every lit material needs a second program that writes it. With shaders compiled in the background, a draw whose program was not ready was left out; on Chrome's default D3D11 backend on Windows those programs take 5 to 20 seconds each, and when the weather turned on the Terrain & Water example the island, the sea and the leaves were gone for about 15 seconds, only tree trunks and crates left standing. A material whose G-buffer program is still compiling now draws with the one it had, which writes no G-buffer for those seconds (the rain may darken the sea as if it were ground until the water's own program is ready).
