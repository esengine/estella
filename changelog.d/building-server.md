---
section: Added
commits:
  - "feat(gameplay): building asks a server, and a base of thousands of pieces costs what stands near the aim"
---
**Players can build one base together, and the server decides what stands.** `BuildCatalog`, `BuildServer` and `BuildClient` in `esengine/gameplay` carry a build mode over the network: `builder.send(client)` asks for the aimed piece, and the server finds the fit again from its own base, asks its physics what is in the way and then the game's own rule, and answers with a reason when it refuses. Of two players after one spot, one gets it. A piece hangs under what it was fitted to, so a base on a ship goes with the ship. Pieces reach everyone as replicated entities, and `WorldPersistence` can bring the base back after a restart through its new `build` option. `prepared.spawn({ onto: entity })` builds a prefab on an entity that is there already, and `server.entityOf(netId)` is the entity a client's message names.
