"""Verify the worker/viewer and measure bounded 32-cubed frames in a real browser."""

from engine.verify import ROOT
from scripts.verification_guard import assert_runtime_not_blocked
from scripts.verify_browser import run_captured
from scripts.verify_volume_replay import replay


def main():
    # Unsupervised workload: an active incident hold stops it before argument parsing or any work.
    assert_runtime_not_blocked(ROOT)
    return _verify(ROOT, run_captured)


def _verify(root, capture):
    return replay(root, capture, 'm1', __doc__)


if __name__ == '__main__':
    raise SystemExit(main())
