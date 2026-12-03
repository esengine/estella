---
section: Fixed
commits:
  - "fix(export): ship textures a component reads as numbers as data"
---
**A terrain's splatmap keeps its paint in a build.** A heightmap or splatmap whose Import Settings still said Colour was cooked as a picture: where its fourth weight was 0 (no rock) its other weights were overwritten with the neighbouring colour, and on the Terrain & Water example the beach and the sea floor were drawn as grass except for one square at the river mouth. A texture that a Terrain's heightmap, splatmap or occlusion map or a Foliage's density or scale map names now ships byte for byte as data, and the build warns that its Use should be set to Data. The example's maps are marked Data.
