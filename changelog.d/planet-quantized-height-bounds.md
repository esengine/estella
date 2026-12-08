---
section: Fixed
commits:
  - fix(render): bound planet pages by their decoded heights
---
**Planet patches stay visible when height quantization moves them into view.** A patch's culling box now follows the heights decoded from its texture, including when a height provider declares a wide range.
