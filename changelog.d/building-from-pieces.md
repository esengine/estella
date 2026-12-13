---
section: Added
commits:
  - "feat(gameplay): building from pieces that snap together - BuildPiece and BuildSocket on a prefab, a solver that fits a held piece to the built sockets nearest the aim and keeps it square, a turned-box clear test that ground never fails, and a Builder that shows a see-through copy, turns it and sets it down joined to its neighbours, on flat worlds and round planets"
  - "feat(editor): link the building components' details headers to their reference entries - BuildPiece, BuildSocket and BuildGhost open the new Building from Pieces guide"
---
**Building from pieces.** A base, a bridge or a vehicle can now be built from prefabs that snap together. Put a **Build Piece** on a prefab's root to give the box its body fills. Put a **Build Socket** on each child entity where a neighbour fits, such as a floor's edges or a wall's base and top, and list the socket kinds it fits.

A `Builder` (from `esengine/gameplay`) runs a build mode's loop. It holds a piece as a see-through copy, green where the piece may go and red where it may not. The copy follows the aim: it snaps to the built socket that puts the piece nearest the aim, keeps square with the piece it fits to, and stands on the ground when nothing is in reach. The player can turn it to the other ways it fits, then set it down as the real piece, joined to its neighbours.

A socket is not used up. A floor's edge holds both the next floor and the wall along it, and an overlap test decides what may still go there. On a planet, a piece stands along the planet's up, and a base stays square to its first foundation. The 3D physics queries gain a turned box overlap, `overlapBox(centre, halfExtents, layers, rotation)`, in both the Jolt and PhysX backends.
