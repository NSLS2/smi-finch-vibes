import asyncio
import time
from unittest.mock import AsyncMock, Mock

import pytest

from acquire.commissioning import Refused
from acquire.workstation import ReviewedXY


def test_only_server_reviewed_pair_submitted_once():
    async def scenario():
        review = ReviewedXY(10)
        p = dict(stack="piezo", x=25, y=40, chi=2.0, dx=-3.0, dy=5.0, units="um")
        camera = Mock()
        camera.read_xy.return_value = [1500.0, 200.0]
        camera.preview.return_value = dict(p)
        controls = AsyncMock()
        await review.offer(camera, p, (100, 80))
        assert p["target"] == [1497.0, 205.0]
        await review.commit(camera, controls, p["move_id"])
        submitted = controls.submit_named.await_args.args
        assert submitted == ("move_piezo_xy", [1500.0, 200.0, -3.0, 5.0])
        with pytest.raises(Refused):
            await review.commit(camera, controls, p["move_id"])
        controls.submit_named.assert_awaited_once()

    asyncio.run(scenario())


def test_huber_uses_native_mm_and_its_own_readbacks():
    async def scenario():
        review = ReviewedXY(10000)
        p = dict(stack='huber', units='mm', x=25, y=40, dx=-10., dy=10., chi=3.)
        camera, controls = Mock(), AsyncMock()
        camera.read_xy.return_value = [1., 2.]
        camera.preview.return_value = p.copy()
        await review.offer(camera, p, (100, 80))
        camera.read_xy.assert_called_once_with('huber')
        await review.commit(camera, controls, p['move_id'])
        camera.preview.assert_called_once_with('huber', 25, 40, 100, 80)
        assert controls.submit_named.await_args.args == ('move_huber_xy', [1., 2., -10., 10.])
        over = dict(stack='huber', units='mm', dx=10.001, dy=0.)
        await review.offer(camera, over, (100, 80))
        assert 'move_id' not in over
    asyncio.run(scenario())


def test_wrong_units_over_cap_expired_and_changed_geometry_never_submit(monkeypatch):
    async def scenario():
        review = ReviewedXY(10)
        camera, controls = Mock(), AsyncMock()
        camera.read_xy.return_value = [3.0, 5.0]
        base = dict(stack="piezo", units="um", x=0.0, y=3.0, dx=1.0, dy=2.0, chi=0.0)
        for update in [dict(stack="huber"), dict(units="mm"), dict(dx=-11.0)]:
            p = dict(base, **update)
            await review.offer(camera, p, (100, 80))
            assert "move_id" not in p
        p = dict(base)
        await review.offer(camera, p, (100, 80))
        camera.preview.return_value = dict(base, chi=2.0)
        with pytest.raises(Refused, match="Chi changed"):
            await review.commit(camera, controls, p["move_id"])
        await review.offer(camera, p, (100, 80))
        with monkeypatch.context() as m:
            now = time.monotonic()
            m.setattr(time, "monotonic", lambda: now + 31.0)
            with pytest.raises(Refused, match="expired"):
                await review.commit(camera, controls, p["move_id"])
        controls.submit_named.assert_not_awaited()

    asyncio.run(scenario())
