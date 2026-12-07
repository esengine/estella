---
section: Added
commits:
  - "feat(modeling): bake-model writes a fractured model's pieces and the prefab that lets them go"
---
**`estella bake-model` writes a fractured model whole.** A model whose last step is `fracture` was refused from the command line ("which the editor writes"), so a project whose models are made by a script could have nothing that breaks. It now writes what the editor does: `<stem>_piece_N.esmesh` for each piece and `<stem>_pieces.esprefab`, each piece a body with a hull of its own mesh, drawn with the whole model's material (or its normal map where it has none) and colour map, and named from the folder the model lies in so a `Breakable` finds them.
