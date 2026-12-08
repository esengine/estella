---
section: Changed
commits:
  - "perf(terrain): a heightmap terrain's pages are made on the planning workers - a frame of walking over centimetre cells gives the terrain 0.4 ms where it gave 8"
---
**A terrain's pages are made off the main thread.** A Terrain of a heightmap (or the engine's noise) made the pages of its nodes on the main thread, a piece a frame within the frame's 8 ms for such work: a millisecond a page, which ground with cells of a metre rarely needs and ground with cells of centimetres needs at every step. They are now made on the planning workers from the ground as data, as a world's painted ground already was, and are the same pages byte for byte. Walking at 5 m/s over cells of 3 cm, the terrain's share of a frame fell from 1.7 ms on average and 8.4 ms at the 95th percentile to 0.3 ms and 0.4 ms. A field of up to 2049 samples a side is sent (one worker holds it; a smaller field is shared among more); a larger one, a terrain with modifiers laid on it, one being edited, and a host without workers make their pages on the main thread as before.
