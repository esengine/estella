---
section: Fixed
commits:
  - "fix(render): wet ground stays wet after the GPU device is lost and rebuilt - the rain's cover map was reported ready while the rebuilt device held it blank, so the wet map's next step took every place for a roof and dried the whole ground for good"
---
**Wet ground stays wet after the graphics device is lost and comes back.** After a device loss, for example when a phone
drops the page's graphics context, the rain's map of what stands overhead was reported ready before it had been drawn
again on the new device. The wet ground's next step read the blank map as a roof over every place. The whole ground
then dried, and it stayed dry, since nothing wetted it again. The map now counts as ready only once it has been drawn on
the current device.
