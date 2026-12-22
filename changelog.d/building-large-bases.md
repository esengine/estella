---
section: Changed
commits:
  - "feat(gameplay): building asks a server, and a base of thousands of pieces costs what stands near the aim"
---
**Aiming a piece costs the same in a large base as in a small one.** Built pieces are kept in a grid that follows the scene, where every aim used to read every piece: 0.1 ms instead of 46 in a base of 5,000. `socketsNear` asks the same grid. The ground a base keeps clear of plants is read from the pieces that stand, so pieces from a scene, a save or the network clear theirs too; `keepPieceZones` does this without a `Builder`. In a project measured in meters, pieces now snap and join within centimeters and not within meters.
