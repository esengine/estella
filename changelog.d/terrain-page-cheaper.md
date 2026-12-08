---
section: Changed
commits:
  - "perf(terrain): a terrain's page costs 40% less to make - ground nothing is laid over read as itself, weights without an array a sample"
---
**A terrain's page is made in less time.** A page is 4489 samples, and each one asked the terrain's modifiers whether any was there (three times), built two arrays for its paint and took a square root the slow way. A page of ground nothing is laid over is now read from the ground itself, its paint is read into an array the source keeps, and the rest is plain arithmetic: a page of a land painted by two splatmaps takes 0.78 ms where it took 1.30 ms, and 0.89 ms where it took 1.45 ms with `Smooth` on (one thread of a desktop). It is the cost of a page wherever it is made, a planning worker or the main thread of a mini-game, an edited terrain or one with modifiers.
