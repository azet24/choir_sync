"""Command-line entry point for ChoirSync."""

import argparse
from collections.abc import Sequence
from importlib.metadata import version
from pathlib import Path


def main(argv: Sequence[str] | None = None) -> int:
    """Handle command-line arguments and return an exit status."""
    parser = argparse.ArgumentParser(
        description="ChoirSync local Wi-Fi choir rehearsal"
    )
    parser.add_argument(
        "--version", action="store_true", help="show the installed version"
    )
    commands = parser.add_subparsers(dest="command")
    timing = commands.add_parser("timing-test", help="start the LAN click test")
    timing.add_argument("--host", default="0.0.0.0", help="bind address")
    timing.add_argument("--port", type=int, default=8080, help="HTTP port")
    serve = commands.add_parser(
        "serve", aliases=["player"], help="start the LAN server"
    )
    serve.set_defaults(host="0.0.0.0", port=8080, songs_dir=None, advertise=None)
    serve.add_argument("--host", help="bind address (default: 0.0.0.0)")
    serve.add_argument("--port", type=int, help="HTTP port (default: 8080)")
    serve.add_argument(
        "--songs-dir", type=Path, help="directory of additional JSON songs"
    )
    serve.add_argument(
        "--advertise", help="LAN IP address to use in the default QR code"
    )
    serve.add_argument(
        "--lead-ms",
        type=int,
        help="minimum rehearsal scheduling lead in ms (default: 1000)",
    )
    parser.set_defaults(
        host="0.0.0.0", port=8080, songs_dir=None, advertise=None, lead_ms=None
    )
    args = parser.parse_args(argv)

    if args.version:
        print(f"ChoirSync {version('choir-sync')}")
    elif args.command == "timing-test":
        if not 1 <= args.port <= 65535:
            timing.error("--port must be between 1 and 65535")
        from choir_sync.timing_test import run_server

        run_server(args.host, args.port)
    else:
        if not 1 <= args.port <= 65535:
            serve.error("--port must be between 1 and 65535")
        if args.songs_dir is not None and not args.songs_dir.is_dir():
            serve.error("--songs-dir must be an existing directory")
        from choir_sync.network import connection_info, interface_addresses
        from choir_sync.server import run_server
        from choir_sync.session_playback import LEAD_MS

        try:
            info = connection_info(
                args.host, args.port, interface_addresses(), args.advertise
            )
        except ValueError as error:
            serve.error(str(error))
        if args.lead_ms is not None and not 350 <= args.lead_ms <= 5000:
            serve.error("--lead-ms must be between 350 and 5000")
        run_server(
            args.host, args.port, info, args.songs_dir, lead_ms=args.lead_ms or LEAD_MS
        )
    return 0
