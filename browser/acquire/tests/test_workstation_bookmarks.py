"""Shared bookmark contract: same records as smi_plans; only load_sample goes to QS."""

from functools import partial
import json
import shutil
import subprocess
import time

import pytest
from redis import Redis
from redis.exceptions import ConnectionError
from redis_json_dict import RedisJSONDict
from smi_plans import Position, SampleStore

from acquire.bookmark_edit import editor, redis_transaction
from acquire.bookmark_view import BookmarkView


@pytest.fixture
def isolated_redis(tmp_path):
    exe = shutil.which("redis-server")
    if not exe:
        pytest.skip("redis-server needed for isolated two-client integration")
    path = str(tmp_path / "redis.sock")
    proc = subprocess.Popen(
        [exe, "--port", "0", "--unixsocket", path, "--save", "", "--appendonly", "no"],
        cwd=tmp_path,
        stdout=subprocess.DEVNULL,
    )
    client = Redis(unix_socket_path=path, db=2, socket_timeout=1, socket_connect_timeout=1)
    try:
        for _ in range(40):
            try:
                if client.ping():
                    break
            except ConnectionError:
                time.sleep(0.05)
        yield client, path
    finally:
        client.close()
        proc.terminate()
        proc.wait(timeout=5)


def test_finch_edits_visible_to_independent_worker_store(isolated_redis):
    client, path = isolated_redis
    worker_client = Redis(unix_socket_path=path, db=2, socket_timeout=1)
    try:
        worker = SampleStore(RedisJSONDict(worker_client, "swaxssamples"))
        pose = {
            "piezo_x": 1500.0,
            "piezo_y": 100.0,
            "piezo_z": 60.0,
            "piezo_chi": 5.0,
            "stage_phi": 2.0,
        }
        edit = editor(partial(redis_transaction, client), lambda: dict(pose))
        hid = edit({"op": "holder", "name": "Test bar"})["holder_id"]
        sid = edit({"op": "capture", "holder_id": hid, "name": "Sample B"})["sample_id"]
        assert worker.get_holder(hid).sample_ids == [sid]
        sample = worker.get_sample(sid)
        assert worker.find_sample("Sample B").id == sid
        assert sample.nominal.frame == "lab" and sample.nominal.piezo_x == 1500
        assert sample.nominal.stage_phi == 2.0 and sample.md["capture_piezo_chi"] == 5.0
        op = {"holder_id": hid, "sample_id": sid, "updated": sample.updated}
        edit(dict(op, op="active"))
        assert (
            worker.get_active_sample().id == sid and worker.magazine().measurement_holder_id is None
        )
        edit(dict(op, op="metadata", md={"notes": "from Finch"}))
        assert worker.get_sample(sid).md["notes"] == "from Finch"
        with pytest.raises(ValueError, match="changed"):
            edit(dict(op, op="metadata", md={"notes": "stale"}))
        fresh = worker.get_sample(sid)
        fresh.refined = Position(frame="lab", piezo_x=1499.0)
        worker.put_sample(fresh)
        with pytest.raises(ValueError, match="Refined position"):
            edit(dict(op, op="assign", updated=fresh.updated))
        read = BookmarkView(
            lambda keys: [
                json.loads(v) if v else None
                for v in client.mget(["swaxssamples" + k for k in keys])
            ]
        )
        assert read.page(hid)["rows"][0]["refined"]["piezo_x"] == 1499.0

        def intervene(staged):
            staged.set_active_sample(None)
            worker.set_measurement_holder(hid)

        with pytest.raises(ValueError, match="another client"):
            redis_transaction(client, ["magazine"], intervene)
        assert (
            worker.magazine().measurement_holder_id == hid and worker.get_active_sample().id == sid
        )
    finally:
        worker_client.close()


def test_edit_duplicate_transfer_remove_are_atomic(isolated_redis):
    client, _ = isolated_redis
    store = SampleStore(RedisJSONDict(client, 'swaxssamples'))
    pose = dict(piezo_x=1., piezo_y=2., piezo_z=3.)
    edit = editor(partial(redis_transaction, client), lambda: pose)
    h1, h2 = [edit(dict(op='holder', name=name))['holder_id'] for name in ('bar', 'plate')]
    sid = edit(dict(op='capture', holder_id=h1, name='film'))['sample_id']

    def change(sid, op, **kw):
        s = store.get_sample(sid)
        return edit(dict(op=op, sample_id=sid, holder_id=s.holder_id, updated=s.updated, **kw))

    change(sid, 'edit', name='annealed', destination=h1, md={'priority': 3})
    assert store.find_sample('film') is None and store.find_sample('annealed').id == sid
    copy = change(sid, 'duplicate', name='repeat')['sample_id']
    assert copy != sid and store.get_sample(copy).md['priority'] == 3
    change(copy, 'position', xyz=[0.,-5.,2.5])
    assert store.get_sample(copy).nominal.piezo_y == -5. and store.get_sample(sid).nominal.piezo_y == 2.
    with pytest.raises(ValueError, match='already indexed'):
        change(sid, 'edit', name='repeat', destination=h1, md={})
    with pytest.raises(ValueError, match='verified mounted'):
        change(sid, 'edit', name='moved', destination=h2, md={})
    assert store.get_holder(h1).sample_ids == [sid, copy] and not store.get_holder(h2).sample_ids
    edit(dict(op='record_mount', holder_id=h2, previous=None))
    pose['piezo_x'] = 4.
    change(sid, 'edit', name='moved', destination=h2, md={'priority': None})
    assert store.get_holder(h1).sample_ids == [copy] and store.get_holder(h2).sample_ids == [sid]
    assert store.get_sample(sid).nominal.piezo_x == 4 and 'priority' not in store.get_sample(sid).md
    change(copy, 'active')
    change(copy, 'remove')
    assert store.get_active_sample() is None and store.find_sample('repeat') is None
    assert not store.get_holder(h1).sample_ids and not client.exists('swaxssamplessample:' + copy)
