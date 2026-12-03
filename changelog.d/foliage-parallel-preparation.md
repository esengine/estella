---
section: Changed
commits:
  - perf(foliage): prepare independent plant parts concurrently
---
**Large foliage sets can finish loading sooner.** Independent plant parts load together using the project's asset concurrency setting. Shared assets are acquired once and parts retain their authored order.
