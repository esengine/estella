---
section: Fixed
commits:
  - fix(render): validate preview and snapshot readback images
---
**Previews and frame snapshots skip incomplete pixel buffers.** Asset previews, skeletal previews and snapshots share one path that checks the image dimensions and byte range, then copies the pixels in upright row order.
