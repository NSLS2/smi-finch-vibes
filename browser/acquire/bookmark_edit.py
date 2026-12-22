"""Workstation metadata edits using the same db=2 records as worker plans."""

import json
import math
from copy import deepcopy
from uuid import uuid4

from redis.exceptions import WatchError
from smi_plans import Holder, Position, Sample, SampleStore
from smi_plans._store import SCHEMA_VERSION


from .bookmark_view import validate_request


def redis_transaction(client, keys, edit):
    """Apply a bounded SampleStore edit atomically, including its secondary indexes."""
    keys = ["schema_version", *keys]
    full = ["swaxssamples" + k for k in keys]  # RedisJSONDict concatenates without a separator.
    with client.pipeline() as pipe:
        try:
            pipe.watch(*full)
            before = {
                k: json.loads(raw) for k, raw in zip(keys, pipe.mget(full)) if raw is not None
            }
            if before.get("schema_version", SCHEMA_VERSION) != SCHEMA_VERSION:
                raise ValueError("Unsupported sample store schema")
            # Models may mutate nested lists, so isolate the staged copy from the original.
            after = deepcopy(before)
            edit(SampleStore(after))
            if after.keys() - set(keys):
                raise ValueError("Unexpected sample-store key")
            pipe.multi()
            for k in keys:
                if k in after and after[k] != before.get(k):
                    pipe.set("swaxssamples" + k, json.dumps(after[k], allow_nan=False))
                elif k in before and k not in after:
                    pipe.delete("swaxssamples" + k)
            pipe.execute()
        except WatchError as exc:
            raise ValueError("Bookmark changed in another client; refresh before editing") from exc


def capture_position(sample, pose):
    sample.nominal = Position(frame='lab', **{k: v for k, v in pose.items() if k != 'piezo_chi'})
    # Older consumers still use these flat coordinates instead of Position.
    for axis in ('x', 'y', 'z', 'th'):
        setattr(sample, 'piezo_' + axis, pose.get('piezo_' + axis))
        stage_axis = 'theta' if axis == 'th' else axis
        setattr(sample, 'hexa_' + axis, pose.get('stage_' + stage_axis))
    if 'piezo_chi' in pose:
        sample.md['capture_piezo_chi'] = pose['piezo_chi']


def transfer_sample(store, sample, holder, destination, pose):
    mag = store.magazine()
    if destination not in mag.holder_ids or mag.measurement_holder_id != destination or sample.refined is not None:
        raise ValueError('Reassignment needs the verified mounted destination and a sample without a refined position')
    target = store.get_holder(destination)
    if sample.id in target.sample_ids:
        raise ValueError('Sample already listed on destination holder')
    holder.sample_ids.remove(sample.id)
    target.sample_ids.append(sample.id)
    store.put_holder(holder)
    store.put_holder(target)
    sample.holder_id, sample.slot = destination, None
    capture_position(sample, pose)


def editor(transact, read_pose):
    def edit_bookmark(spec):
        spec = validate_request(spec)
        op = spec["op"]
        if op == "goto":
            raise ValueError("Motion is a QueueServer plan, not a Redis edit")
        hid = uuid4().hex if op == "holder" else spec["holder_id"]
        sid = spec["sample_id"] if "sample_id" in spec else uuid4().hex
        name = spec.get("name")
        md = spec.get("md", {})
        pose = {}
        transfer = op == 'edit' and spec['destination'] != hid
        if op in ("capture", "assign") or transfer:
            pose = read_pose()
            if not {"piezo_x", "piezo_y", "piezo_z"} <= pose.keys() or not all(
                map(math.isfinite, pose.values())
            ):
                raise ValueError("Missing or invalid stage readback; no bookmark saved")
        keys = ["magazine", "holder:" + hid]
        if op not in ("holder", "record_mount"):
            keys += ["sample:" + sid, "index:name"]
        if transfer:
            keys.append('holder:' + spec['destination'])
        if op == 'duplicate':
            new_id = uuid4().hex
            keys.append('sample:' + new_id)

        def edit(store):
            mag = store.magazine()
            if op == "holder":
                store.put_holder(Holder(id=hid, name=name))
                mag.holder_ids.append(hid)
                store._put_magazine(mag)
                return
            if hid not in mag.holder_ids:
                raise ValueError("Holder is no longer in this magazine")
            holder = store.get_holder(hid)
            if op == "record_mount":
                if mag.measurement_holder_id != spec["previous"] or holder.id != hid:
                    raise ValueError(
                        "Holder record changed; refresh before recording the physical mount"
                    )
                store.set_measurement_holder(hid)
                return
            if op == "capture":
                if name in store._name_index():
                    raise ValueError("Sample name already indexed; choose a distinct name")
                sample = Sample(id=sid, name=name, holder_id=hid)
                capture_position(sample, pose)
                store.put_sample(sample)
                holder.sample_ids.append(sid)
                store.put_holder(holder)
                return
            sample = store.get_sample(sid)
            if (
                sample.holder_id != hid
                or sid not in holder.sample_ids
                or sample.updated != spec["updated"]
            ):
                raise ValueError("Sample changed; refresh and reselect it")
            if op == 'remove':
                if sample.history or sample.alignments:
                    raise ValueError('This sample has scan or alignment history; use the archive workflow to remove it')
                store.delete_sample(sid)
                holder.sample_ids.remove(sid)
                store.put_holder(holder)
                if mag.active_sample_id == sid:
                    store.set_active_sample(None)
                return
            if op in ('edit', 'duplicate'):
                index = store._name_index()
                if name in index and (op == 'duplicate' or index[name] != sid):
                    raise ValueError('Sample name already indexed; choose a distinct name')
                if op == 'duplicate':
                    copy = Sample(id=new_id, holder_id=hid, name=name, md=dict(sample.md),
                                  nominal=sample.runnable_position(), incident_angles=list(sample.incident_angles))
                    store.put_sample(copy)
                    holder.sample_ids.append(new_id)
                    store.put_holder(holder)
                    return
                if transfer:
                    transfer_sample(store, sample, holder, spec['destination'], pose)
                if name != sample.name and index.get(sample.name) == sid:
                    del index[sample.name]
                    store._put_name_index(index)
                sample.name = name
                sample.md.update(md)
                if sample.md.get('priority') is None:
                    sample.md.pop('priority', None)
                store.put_sample(sample)
            elif op == 'position':
                if sample.refined is not None or sample.nominal.frame != 'lab':
                    raise ValueError('Only unrefined lab-frame nominal positions can be edited')
                for key, value in zip(('piezo_x', 'piezo_y', 'piezo_z'), spec['xyz']):
                    setattr(sample.nominal, key, value)
                    setattr(sample, key, value)
                store.put_sample(sample)
            elif op == "metadata":
                sample.md.update(md)
                store.put_sample(sample)
            elif op == "assign":
                if sample.refined is not None:
                    raise ValueError(
                        "Refined position exists; review alignment before replacing nominal"
                    )
                capture_position(sample, pose)
                store.put_sample(sample)
            else:
                store.set_active_sample(sid)  # Intent only; selecting does not move any motor.

        transact(keys, edit)
        return {
            "state": "saved",
            "holder_id": spec.get('destination', hid),
            "sample_id": new_id if op == 'duplicate' else sid if op not in ("holder", "record_mount") else None,
        }

    return edit_bookmark
