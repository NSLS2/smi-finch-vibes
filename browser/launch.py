"""Launch the native Finch workstation on loopback using its locked environment."""

import argparse
import json
import math
import os
from pathlib import Path
import secrets


ROOT = Path(__file__).resolve().parent


def add_beamline_options(parser):
    panel = parser.add_argument_group('Acquire tab')
    panel.add_argument('--live-camera-config', help='Microscope YAML (default: BEAM_IMAGE_CONFIG or ~/smi-acquire/config/microscope.local.yaml)')
    panel.add_argument('--exposure-device', help='Verified QueueServer setpoint for this camera')
    jogs = panel.add_mutually_exclusive_group()
    jogs.add_argument('--piezo-jogs', action='store_true', help='Enable the five named piezo jogs')
    panel.add_argument('--huber-jogs', action='store_true', help='Also enable the five Huber jog controls')
    jogs.add_argument('--jog-axis', help='Single commissioned worker motor')
    panel.add_argument('--jog-step', type=float, help='Positive fixed jog distance in motor units')
    panel.add_argument('--jog-units', help='Units for a single jog axis')
    panel.add_argument('--angular-step-deg', type=float, help='Piezo theta/chi jog step')
    panel.add_argument('--click-move-max-um', type=float, default=10000, help='Confirmed camera XY per-axis limit in µm (default 10000; 0 for preview only)')
    panel.add_argument('--queue-controls', action='store_true', help='Enable Acquire RunEngine actions')
    panel.add_argument('--bookmarks', action='store_true', help='Enable shared sample records in Acquire')
    panel.add_argument('--bookmark-goto-max-um', type=float, help='Enable bounded piezo XYZ bookmark recall')


def main(*, beamline=True):
    description = __doc__ if beamline else 'Launch the analysis-only Finch app on loopback.'
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument('--port', type=int, default=5017)
    if beamline:
        add_beamline_options(parser)
    args = parser.parse_args()
    if beamline and args.bookmark_goto_max_um is not None and (not args.bookmarks or not math.isfinite(args.bookmark_goto_max_um) or args.bookmark_goto_max_um <= 0):
        parser.error('--bookmark-goto-max-um needs --bookmarks and a finite positive limit')
    if beamline and not 0 <= args.click_move_max_um <= 10000:
        parser.error('--click-move-max-um must be in [0, 10000]')
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")
    legacy = Path(
        os.environ.get("SMI_BROWSER_SOURCE", ROOT.parent.parent / "smi-browser")
    ).resolve()
    python = ROOT / ".pixi/envs/default/bin/python"
    if not python.is_file() or not (legacy / "tiled_browser.py").is_file():
        parser.error(
            "install the Finch Pixi environment and provide the smi-browser source checkout"
        )
    assets = ROOT / ('dist' if beamline else 'dist-analysis')
    if not all(
        (assets / f).is_file() for f in ("workspace.js", "plotly.min.js")
    ):
        parser.error("build the Finch frontend with bash build.sh first")
    cache_home = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    cache = cache_home / "smi-browser-finch"
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    password = secrets.token_hex(16)
    # Display the temporary local password only on the operator's terminal.
    with open("/dev/tty", "w") as tty:
        print(
            f"Open http://127.0.0.1:{args.port}/browser\n"
            f"Workstation password: {password}",
            file=tty,
        )
    env = dict(
        os.environ,
        SMI_BROWSER_SOURCE=str(legacy),
        SMI_BROWSER_CACHE_DIR=str(cache / "scans"),
        SMI_LOCAL_PASSWORD=password,
        PYTHONNOUSERSITE="1",
        PYTHONDONTWRITEBYTECODE="1",
        PYTHONPATH=os.pathsep.join(
            [str(ROOT), str(legacy), str(ROOT.parent.parent / "smi-tiled/src"),
             str(Path(os.environ.get('SMI_PROFILE_SOURCE', Path.home() / '.ipython/profile_collection')) / 'src')]
        ),
    )
    if beamline:
        env['FINCH_ACQUIRE_OPTIONS'] = json.dumps(vars(args))
    entry = 'beamline_server.py' if beamline else 'server.py'
    os.execve(python, [str(python), str(ROOT / entry), str(args.port)], env)


if __name__ == "__main__":
    main()
