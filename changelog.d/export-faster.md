---
section: Changed
commits:
  - "perf(export): exporting again with nothing changed takes less than half as long"
---
**Exporting a project is much faster, most of all the second time.** The small copies of streamed textures are now kept between exports, and the content hash every shipped file gets is several times quicker (it also no longer needs BigInt on the device).
