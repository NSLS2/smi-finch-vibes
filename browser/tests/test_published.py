from types import SimpleNamespace

from fastapi.testclient import TestClient

import published
from beamline_server import application
from examples import synthetic_result
from server import Workstation
import smi_tiled.upload


def test_publication_history_excludes_partial_revisions():
    def snapshot(key):
        return dict(active_revision=key, source_uid='uid', source_catalog='smi/migration')

    class Scan(dict):
        metadata = snapshot('current')
        metadata_revisions = [dict(revision_number=i, attributes=dict(metadata=m))
                              for i, m in enumerate([{}, snapshot('first'), snapshot('second')])]

    scan = Scan.fromkeys(['first', 'second', 'current', 'unfinished'])
    assert [m['active_revision'] for m in published._snapshots(scan, 'uid')] == ['current', 'second', 'first']
    assert not published._snapshots(scan, 'different-uid')


def test_only_confirmed_export_publishes_in_memory_result(monkeypatch):
    ws = Workstation()
    root = object()
    ws.catalog = SimpleNamespace(parent=SimpleNamespace(parent=root))
    monkeypatch.setenv('TILED_BLUESKY_WRITING_API_KEY_SMI', 'fixture')
    uploads = []

    def upload(session, result, **kw):
        assert session.reader is root
        uploads.append(result.uid)
        return SimpleNamespace(catalog_url='published')

    class Writer:
        def __init__(self, reader):
            self.reader = reader

        def close(self):
            pass

    Writer.upload = upload
    monkeypatch.setattr(smi_tiled.upload, 'UploadSession', Writer)
    monkeypatch.setattr(ws, 'start', lambda label, work: work(lambda *args: None))
    args = {'uids': ['uid']}
    with TestClient(application('offline', ws)) as client:
        assert client.post('/api/tiled-export-preview', json=args).status_code == 403
        client.headers['Authorization'] = 'Bearer offline'
        assert client.post('/api/tiled-export-preview', json=args).json()['unavailable'] == ['uid']
        ws.keep('uid', synthetic_result('uid', progress=lambda *args: None), {})
        assert client.post('/api/tiled-export-preview', json=args).json()['unavailable'] == []
        assert client.post('/api/tiled-export', json=args).status_code == 400
        assert uploads == []
        assert client.post('/api/tiled-export', json=dict(args, confirm=True)).json()['published'] == {'uid': 'published'}
        monkeypatch.setattr(smi_tiled.upload, 'UploadSession', lambda tiled_uri, catalog: None)
        assert not client.post('/api/tiled-export-preview', json=args).json()['has_writer']
        assert client.post('/api/tiled-export', json=dict(args, confirm=True)).status_code == 400
    assert uploads == ['uid']
