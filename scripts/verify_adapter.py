"""Name the native adapter the engine will use, and fail unless it is hardware.

The Python engines take whatever adapter wgpu returns for a high-performance request, and a
software rasterizer satisfies that request too. A result that is claimed for a GPU therefore
needs the adapter's identity beside it. The release gate runs this first in its native stage
and keeps the printed identity in its report.
"""
import json
import os

HARDWARE_ADAPTER_TYPES = ('DiscreteGPU', 'IntegratedGPU')


def adapter_identity() -> dict:
    """The adapter every Python engine in this environment is given; raises when there is none."""
    import wgpu

    adapter = wgpu.gpu.request_adapter_sync(power_preference='high-performance')
    if adapter is None:
        raise RuntimeError('No GPU adapter found')
    return dict(adapter.info)


def hardware_error(info) -> str | None:
    """Why this adapter cannot stand for a GPU, or None for a discrete or integrated GPU."""
    kind = info.get('adapter_type')
    if kind in HARDWARE_ADAPTER_TYPES:
        return None
    name = info.get('device') or info.get('description') or 'unnamed adapter'
    return f'adapter type {kind!r} is not hardware ({name})'


def main() -> int:
    from scripts.verification_guard import guarded_entry
    guarded_entry('gpu', 60, module='scripts.verify_adapter')
    if os.environ.get('STATE_SPACE_VERIFICATION_KIND') == 'cpu':
        raise RuntimeError('The adapter probe requests a native adapter and cannot run inside a CPU verification job')
    try:
        info = adapter_identity()
    except Exception as error:  # wgpu raises RuntimeError without a usable backend.
        print(json.dumps({'adapter': None, 'hardware': False,
                          'error': f'{type(error).__name__}: {error}'.splitlines()[0]}), flush=True)
        return 1
    error = hardware_error(info)
    print(json.dumps({'adapter': info, 'hardware': error is None, **({'error': error} if error else {})},
                     sort_keys=True, default=str), flush=True)
    return int(error is not None)


if __name__ == '__main__':
    raise SystemExit(main())
