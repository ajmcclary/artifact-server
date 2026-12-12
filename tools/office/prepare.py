"""Source entry point for python3.12 -I -B prepare.py."""

import sys
from pathlib import Path

required = (3, 12)
if sys.version_info < required:
    sys.exit("Office preparation failed. Python 3.12 or later is required.")
sys.path.insert(0, str(Path(__file__).resolve().parent))
from artifact_office.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
