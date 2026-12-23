# Acquire workstation handoff

The tab and its domain tests are adapted from `smi-acquire-handoff-2026-12-03.patch`
(`EliotGann/smi-acquire`, `feat/queueserver-workstation`, `eee3501`, BSD-3-Clause).
The microscope YAML schema, subsampling and rotation-aware calibration follow
that checkout. For the SMI OAV PVA stream, Finch checks `Pva1:NDArrayPort`
before serving frames and restores a restart value of `PSA` to `TRANS1`.
Other unexpected routes are reported without changing them. Simulation objects are confined to tests. The sample record schema is
provided by `smi-plans` at the revision pinned in the browser Pixi environment.

See the [workstation guide](../README.md#acquire) for the ordinary launcher.

## Registering bookmark edits on a worker

For new bookmark writes, deploy this directory as the Python package `acquire`
on the QueueServer worker (its parent must be on the worker's Python path).
The binding imports only `worker_bookmarks`, `bookmark_edit` and `bookmark_view`;
the worker needs Bluesky, redis-py and the compatible SMI `SampleStore`, not the
Finch frontend or the browser server. In worker startup, after `piezo` and
`stage` are available:

```python
from acquire.worker_bookmarks import bookmark_plan as _bookmark_plan

edit_sample_bookmark = _bookmark_plan(piezo, stage)
```

Add the exact plan name `edit_sample_bookmark` to the root and intended
operator groups' plan allow-lists. Review and deploy through the normal profile
workflow; refresh the idle worker's plan inventory and permissions. Finch reads
the advertised plan list. It does not upload code, change worker permissions,
or fall back to writing Redis when that plan is unavailable. The worker must
have access to the existing shared db=2 sample store. Stale versions, conflicting
mount changes and concurrent Redis updates are rejected. Recall remains a
separate existing `load_sample` motion plan.
