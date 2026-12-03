"""Count actual Tiled client requests against a deterministic offline transport."""

from contextlib import nullcontext
from dataclasses import asdict
from types import SimpleNamespace

import httpx
import numpy as np
from tiled.client.array import ArrayClient
from tiled.client.container import Container
from tiled.structures.array import ArrayStructure

from server import Workstation
from science import BrowseRun, scalar_frame
from examples import Run


def test_frame_requests(monkeypatch, tmp_path):
    monkeypatch.setenv("SMI_BROWSER_CACHE_DIR", str(tmp_path))
    pixels = np.arange(3 * 12 * 16, dtype=np.uint16).reshape(3, 12, 16)
    root = "https://fixture.invalid/metadata/catalog"
    accesses = []

    def item(path, array=False):
        structure = (
            asdict(ArrayStructure.from_array(pixels)) if array else {"contents": None}
        )
        return dict(
            id=path.split("/")[-1],
            attributes=dict(
                metadata={"stop": {"exit_status": "success"}},
                structure=structure,
                structure_family="array" if array else "container",
            ),
            links={"self": root + path, "full": "https://fixture.invalid/array/full"},
        )

    def respond(req):
        path = req.url.path
        if path.startswith("/metadata/catalog/"):
            tail = path.removeprefix("/metadata/catalog")
            response = httpx.Response(
                200, json={"data": item(tail, tail.endswith("/camera"))}
            )
        else:
            assert path == "/array/full"
            i = int(req.url.params["slice"].split(",")[0])
            response = httpx.Response(200, content=pixels[i].tobytes())
        accesses.append((path, req.url.params.get("slice"), len(response.content)))
        return response

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        context = SimpleNamespace(
            http_client=http,
            throttle=nullcontext,
            tracking_progress=lambda **_: nullcontext(),
            progress_state=None,
            signal_retry_resolved=lambda: None,
        )
        ws = Workstation()
        ws.catalog = Container(
            context,
            item=item(""),
            structure_clients={"array": ArrayClient, "container": Container},
        )
        # Compare chained discovery using the same installed client and transport.
        for i in [1, 2]:
            np.testing.assert_array_equal(
                ws.catalog["run"]["primary"]["camera"][i], pixels[i]
            )
        assert len(accesses) == 8
        accesses.clear()
        for i in [1, 2, 1]:
            result = ws.run_action("frame", dict(uid="run", field="camera", index=i))
            np.testing.assert_array_equal(result["z"], pixels[i])
        assert [p for p, _, _ in accesses] == [
            "/metadata/catalog/run",
            "/metadata/catalog/run/primary/camera",
            "/array/full",
            "/array/full",
        ]
        assert [size for p, _, size in accesses if p == "/array/full"] == [
            pixels[0].nbytes
        ] * 2


def test_completed_composite_scalar_cache(monkeypatch, tmp_path):
    monkeypatch.setenv("SMI_BROWSER_CACHE_DIR", str(tmp_path))
    run = Run("closed", 1)
    run.metadata["stop"] = {"exit_status": "success"}
    browse = BrowseRun(run)
    frame, images = scalar_frame(run, "arc20", "closed", browse)
    detector = run["arc20"]["camera"]
    assert browse.detector("arc20", "camera") is detector and not detector.reads

    def unexpected():
        raise AssertionError("warm scan reread the scalar table")

    monkeypatch.setattr(run["arc20"]["internal"], "read", unexpected)
    again, shapes = scalar_frame(run, "arc20", "closed", browse)
    assert shapes == images and again[frame.columns].equals(frame)
