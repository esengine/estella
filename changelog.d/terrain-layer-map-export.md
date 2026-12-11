---
section: Fixed
commits:
  - fix(terrain): keep layer map paths and pixels valid in exported games
---
**Exported terrain layers find their maps and keep their source pixels.** Relative map paths resolve from the layer file. Exports keep these maps readable by the layer packer when texture compression or atlasing is enabled.
