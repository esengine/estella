---
section: Fixed
commits:
  - fix(render): preserve bloom threshold and radius through volume fades
---
**Bloom fades without lowering its brightness threshold or shrinking its halo at a volume edge.** The volume weight fades the intensity, including the default intensity when it is left unset.
