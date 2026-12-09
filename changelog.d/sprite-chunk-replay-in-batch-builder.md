---
internal: The sprite chunks' copying of their draws out and back in moved into the batch builder, where every draw command is built; nothing a project can call or draw changes.
commits:
  - refactor(render): sprite chunks record and replay their draws through the batch builder, the one place draw commands are built
---
