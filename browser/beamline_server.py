"""Local workstation entry point: add beamline operations to the analysis app."""

from contextlib import asynccontextmanager
from inspect import signature
import json
import os

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
import httpx

from acquire.service import Acquisition, acquire_error
from acquire import planner
import qserver
from server import ROOT, Workstation, create_app, public_error, selected_uids, serve


def tiled_export(ws, data, *, preview):
    from smi_tiled.integrator import CombinedReductionResult
    from smi_tiled.upload import UploadSession

    uids = selected_uids(data)
    unavailable = [uid for uid in uids if uid not in ws.results or
                   not isinstance(ws.results[uid][0], CombinedReductionResult)]
    # Analysis checkouts may still have the early URI-only upload stub.
    compatible = 'reader' in signature(UploadSession).parameters and callable(getattr(UploadSession, 'close', None))
    has_writer = compatible and bool(os.environ.get('TILED_BLUESKY_WRITING_API_KEY_SMI'))
    if preview:
        return dict(has_writer=has_writer, compatible=compatible, unavailable=unavailable)
    if not compatible:
        raise ValueError('This smi-tiled checkout lacks the workstation publishing API')
    if unavailable or not has_writer or data.get('confirm') is not True:
        raise ValueError('Confirm export on the writing workstation after processing the selected transmission scans')
    selected = [(uid, *ws.results[uid]) for uid in uids]
    reader = ws.cat().parent.parent

    def publish(progress):
        session = UploadSession(reader=reader)
        written, failures = {}, {}
        try:
            for uid, result, params in selected:
                if ws.cancel.is_set():
                    break
                progress('Publishing ' + uid, len(written) + len(failures), len(selected))
                try:
                    publication = session.upload(result, overwrite='always', extra_params=params)
                    written[uid] = publication.catalog_url
                except Exception as exc:
                    failures[uid] = public_error(exc)
                if ws.cancel.wait(0.1):
                    break
        finally:
            session.close()
        return dict(published=written, failures=failures,
                    remaining=[uid for uid in uids if uid not in written and uid not in failures])

    return ws.start('Tiled export', publish)


def application(password, ws=None):
    ws = ws or Workstation()
    router = APIRouter()

    @router.post('/api/planner-catalog')
    def planner_catalog():
        return dict(axes=planner.catalog(), alignments=planner.registry.ALIGNMENT_ROUTINES)

    @router.post('/api/planner-coverage')
    def planner_coverage(settings: planner.Coverage):
        return planner.coverage(settings)

    @router.post('/api/planner-preview')
    def planner_preview(draft: planner.Draft):
        try:
            return planner.preview(draft)
        except (ValueError, KeyError, TypeError, OverflowError) as exc:
            raise HTTPException(400, str(exc)) from None

    @asynccontextmanager
    async def lifespan(app):
        with httpx.Client(timeout=httpx.Timeout(5, connect=2), follow_redirects=False,
                          limits=httpx.Limits(max_connections=8)) as client:
            app.state.queue_client = client
            try:
                yield
            finally:
                if app.state.acquisition is not None:
                    app.state.acquisition.cleanup.close()

    @router.api_route('/api/acquire/{resource}', methods=['GET', 'POST'])
    async def acquisition(resource: str, request: Request):
        if app.state.acquisition is None:
            key = os.environ.get('QSERVER_HTTP_SERVER_API_KEY')
            if not key:
                raise HTTPException(503, 'Launch local-browser with QSERVER_HTTP_SERVER_API_KEY set.')
            try:
                app.state.acquisition = Acquisition.live(os.environ.get('QSERVER_HTTP_SERVER_URI', qserver.SMI_QUEUE),
                    key, json.loads(os.environ.get('FINCH_ACQUIRE_OPTIONS', '{}')))
            except ValueError as exc:
                raise HTTPException(503, str(exc)) from None
        service = app.state.acquisition
        try:
            if request.method == 'GET':
                result = await service.get(resource, request.query_params)
            else:
                body = await request.json()
                if not isinstance(body, dict):
                    raise ValueError('Expected an Acquire request object.')
                result = await service.post(resource, body)
        except HTTPException:
            raise
        except Exception as exc:
            raise acquire_error(exc) from None
        if isinstance(result, Response):
            return result
        return JSONResponse(result, headers={'Cache-Control': 'no-store'})

    @router.post('/api/qserver-{operation}')
    def queue(operation: str, data: dict):
        result = qserver.forward(app.state.queue_client, operation, data)
        return JSONResponse(result, headers={'Cache-Control': 'no-store'})

    @router.post('/api/tiled-export-preview')
    @router.post('/api/tiled-export')
    def export(request: Request, data: dict):
        try:
            with ws.lock:
                result = tiled_export(ws, data, preview=request.url.path.endswith('-preview'))
            return JSONResponse(result, headers={'Cache-Control': 'no-store'})
        except Exception as exc:
            raise HTTPException(400, public_error(exc)) from None

    app = create_app(password, ws, assets_dir=ROOT / 'dist', beamline_routes=router, lifespan=lifespan)
    app.state.acquisition = None
    return app


if __name__ == '__main__':
    serve(application)
