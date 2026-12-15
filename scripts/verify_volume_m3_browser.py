"""Hardware GPU conformance, exact gameplay replay, and complete 64-cubed frames."""
import sys

from engine.verify import ROOT
from scripts.verify_browser import run_captured
from scripts.verify_volume_replay import replay


def main():
    from scripts.verification_guard import guarded_entry
    guarded_entry('frames' if '--frames-only' in sys.argv else 'gpu', 600)
    return _verify(ROOT, run_captured)


def _verify(root, capture):
    return replay(root, capture, 'm3', __doc__)


if __name__ == '__main__':
    raise SystemExit(main())
