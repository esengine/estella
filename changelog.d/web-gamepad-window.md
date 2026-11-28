---
section: Fixed
commits:
  - fix(input): poll Web gamepads in the input canvas window
---
**Web gamepads follow the game canvas.** A canvas in another window uses that window's gamepads and hot-plug events. Embedded games where the browser denies gamepad access can continue to process other input.
