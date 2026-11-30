---
section: Fixed
commits:
  - fix(render): dynamic resolution does not count the swapchain wait as busy time
---
**Dynamic resolution steps down on a GPU-bound native device that has no GPU timer.** The frame's busy time held the wait
for a swapchain image, so a GPU that was behind read as a busy CPU and resolution stayed at 1. That wait is now left out,
and `Quality.report()` lists `gpu-timer-unavailable` where only frame times can be judged.
