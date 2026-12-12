---
section: Added
commits:
  - "feat(editor): teach model tools to trace character sheets and edit control meshes"
  - "feat(modeling): trace character views and bake rigged prefabs from the CLI"
---
**Build a character from measured front and profile views and place it in a scene with its rig.** The new `turnaround` step builds cross sections from a drawing. Use `cage` to shape individual parts such as folds, locks of hair or eyelids. The editor includes a worked boot example. The `bake-model` command now writes the bound mesh, prefab, clips and any animation controller beside the source. Its character sheet shows the front, profile, back and a three-quarter view.
