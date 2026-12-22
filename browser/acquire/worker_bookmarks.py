"""QueueServer profile binding for non-motion sample edits. Never loaded by the UI."""

import asyncio
from functools import partial

import bluesky.plan_stubs as bps

from .bookmark_edit import editor, redis_transaction
from .bookmark_view import redis_client, validate_request


def bookmark_plan(piezo, stage):
    def edit_sample_bookmark(spec):
        """Edit a shared sample record; capture/assign use this worker's motor readbacks."""
        spec = validate_request(spec)
        pose = {}
        if spec["op"] in ("capture", "assign") or (spec['op'] == 'edit' and spec['destination'] != spec['holder_id']):
            for name, stack, axes in [
                ("piezo", piezo, ("x", "y", "z", "th", "chi")),
                ("stage", stage, ("x", "y", "z", "theta", "phi", "chi")),
            ]:
                for axis in axes:
                    motor = getattr(stack, "ch" if name == "piezo" and axis == "chi" else axis)
                    pose[f"{name}_{axis}"] = float((yield from bps.rd(motor)))

        def save():
            with redis_client() as client:
                edit = editor(partial(redis_transaction, client), lambda: pose)
                return edit(spec)

        # The RunEngine waits for the bounded Redis transaction without blocking its loop.
        yield from bps.clear_checkpoint()  # a resumed plan must not replay a committed edit
        tasks = yield from bps.wait_for([lambda: asyncio.to_thread(save)])
        return tasks[0].result()

    return edit_sample_bookmark
