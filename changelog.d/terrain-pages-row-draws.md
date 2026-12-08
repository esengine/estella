---
section: Changed
commits:
  - "perf(terrain): a row of a terrain's pages is one draw - 300 pages in 7 frames where they took 11, 432 under modifiers in 7 where they took 12"
---
**A heightmap terrain's pages are drawn a row of the atlas at a time.** Each page was two or three draws of its own, and what a draw costs is the main thread's time to issue it: about a tenth of a millisecond a page. The pages a frame asks for are now drawn a row of the atlas in one draw a target; what each page is travels in a small texture a slot wide, and a texel finds its page by where it is drawn. With that cost gone a frame asks for 64 pages to begin with where it asked for 16. On a desktop (WebGL2) the 300 pages of a ground are all there 7 frames after the scene loads where they took 11, and the 432 of a ground with four modifiers in 7 where they took 12, with about 165 ms of the main thread's time where it was 230; at a fifth of that CPU speed, 7 frames against 13 to 22, and 27 to 29 against 41. The pages themselves are the same.
