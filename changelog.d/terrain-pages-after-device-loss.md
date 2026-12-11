---
section: Fixed
commits:
  - "fix(terrain): a ground's pages are made again once a recovered GPU device is whole - pages made while the device was still owed its content were baked from a blank height field, so after a lost context the ground stayed flat and unpainted, its far hills and the grass coloured from it gone"
---
**The ground looks as it did after the GPU context is lost and comes back.** A rebuilt device is drawn on while the textures it
lost are sent again, and a terrain made its pages in that time from a height field that had not been sent yet. Those pages
stayed: the ground came back flat and grey, with its distant hills and the shadows on it gone, and grass that takes its colour
from the ground was grey too. The terrain now makes its pages again once the device has everything back.
