"""Allow ChoirSync to run with ``python -m choir_sync``."""

from choir_sync.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
