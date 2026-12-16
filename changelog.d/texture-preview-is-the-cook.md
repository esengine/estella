---
section: Fixed
commits:
  - "fix(assets): one source for how the project shapes a texture's cook - a texture read as numbers is Data, a terrain's or a tile document's images stay whole, and Max Size follows the Compress textures box"
  - "fix(textures): the editor's texture preview and the inspector's ship prediction take the export's cook inputs"
---
**The editor draws each texture as the build ships it.** With Build > Compress textures clear, a build ships every image at its own size, but the editor drew it capped at its Max Size; it now draws it whole too, and the inspector's "ships at" size says the same. The editor also keeps a terrain layer's images as their files and reads a texture a Terrain uses as a heightmap or splatmap as Data, as the export always did. The inspector says a texture goes on an atlas page only where the packer takes it: not one a mesh draws, nor one whose Use is Data.
