"""Launch the native Finch workstation on loopback using its locked environment."""

import argparse
import os
from pathlib import Path
import secrets


ROOT = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5017)
    args = parser.parse_args()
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
    if not all(
        (ROOT / "dist" / f).is_file() for f in ("workspace.js", "plotly.min.js")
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
            [str(ROOT), str(legacy), str(ROOT.parent.parent / "smi-tiled/src")]
        ),
    )
    os.execve(python, [str(python), str(ROOT / "server.py"), str(args.port)], env)


if __name__ == "__main__":
    main()
