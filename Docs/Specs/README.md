# Specs

**Type:** Index · **Status:** Living

The repository is the issue tracker (`.harness/config.yml`, `tracker.kind: none`): every ticket
— Initiative, Epic, Task or Spike — is a folder here, written and advanced by the Northmill
harness's pipeline skills (`nm-specify`, `nm-refine`, `nm-implement`, `nm-spike`). The layout,
fields and stage artifacts are the plugin's `references/tracker.md`, section "kind: none".

- **Keys:** `GIL-NNN`, three digits, from one repo-wide sequence, never reused: the next key is the
  highest folder here plus one (`GIL-006` after `GIL-005`). An Epic's children take
  `GIL-<epic>-<nn>` (`GIL-003-04`) and live in subfolders of the Epic's folder.
- **Runs:** the harness observer records each pipeline run in `<KEY>.runs/` beside the ticket.
- **Legacy specs:** `GIL-001` to `GIL-005` predate the harness; their numbered sections combine
  the business spec and the technical refinement, and their header says so.
- **After it ships:** a ticket is the historical record of what was asked for. A mechanism that
  needs to stay documented belongs in [`../BusinessLogic/`](../BusinessLogic/README.md), written
  in the same commit as the code.
