"""Entry point so ``python -m devicepar`` works without installing."""

import sys

from .cli import main

sys.exit(main())
