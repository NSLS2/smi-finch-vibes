"""A live browser connection owns its Tiled subscriptions and closes them on disconnect."""

import asyncio
import json

from live_stream import LiveStreamManager


async def events(catalog, uid, run):
    loop = asyncio.get_running_loop()
    changed = asyncio.Event()
    pending = {}

    def emit(key, value):
        def store():
            pending[key] = value
            changed.set()

        loop.call_soon_threadsafe(store)

    manager = LiveStreamManager(
        catalog,
        on_new_run=lambda u: emit("new", u),
        on_primary_extended=lambda u: emit("primary", u),
        on_frame_extended=lambda u, f, n: emit("frame", [u, f, n]),
        on_error=lambda stage, exc: emit("fallback", stage),
    )

    def start():
        manager.start()
        manager.watch_run(uid, run)

    # Do not abandon a setup thread midway through subscribing on a disconnect.
    setup = asyncio.create_task(asyncio.to_thread(start))
    try:
        await asyncio.shield(setup)
        while True:
            try:
                await asyncio.wait_for(changed.wait(), timeout=15)
            except TimeoutError:
                pass
            message = json.dumps(dict(pending)) + "\n"
            pending.clear()
            changed.clear()
            yield message
            await asyncio.sleep(0.3)
    finally:
        # Starlette may cancel the generator while it is sending an event.
        # The independent cleanup task finishes even inside its cancel scope.
        async def close():
            try:
                await setup
            finally:
                await asyncio.to_thread(manager.stop)

        await asyncio.shield(asyncio.create_task(close()))
