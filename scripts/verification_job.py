"""Whether this process is really inside the supervisor job its environment names.

STATE_SPACE_VERIFICATION_JOB is a claim any shell can make. On Windows the supervisor
runs its workload in a named Job object, so the claim can be checked: the name must
exist and this process must be a member. A child process inherits that membership,
which lets a Node entry point ask through `python -m scripts.verification_job`.
POSIX containment is a process group with no name to look up, so the claim is
accepted there as before.
"""
import ctypes
import os
import re


def live_job(run_id=None) -> bool:
    run_id = os.environ.get('STATE_SPACE_VERIFICATION_JOB') if run_id is None else run_id
    if not run_id:
        return False
    if os.name != 'nt':
        return True
    if not re.fullmatch(r'[0-9a-f]{32}', run_id):
        return False
    from ctypes import wintypes as W
    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.OpenJobObjectW.argtypes = [W.DWORD, W.BOOL, W.LPCWSTR]
    k.OpenJobObjectW.restype = W.HANDLE
    k.IsProcessInJob.argtypes = [W.HANDLE, W.HANDLE, ctypes.POINTER(W.BOOL)]
    k.GetCurrentProcess.restype = W.HANDLE
    k.CloseHandle.argtypes = [W.HANDLE]
    handle = k.OpenJobObjectW(0x4, False, 'Local\\StateSpaceVerify-' + run_id)  # JOB_OBJECT_QUERY
    if not handle:
        return False
    try:
        member = W.BOOL()
        return bool(k.IsProcessInJob(k.GetCurrentProcess(), handle, ctypes.byref(member)) and member.value)
    finally:
        k.CloseHandle(handle)


if __name__ == '__main__':
    raise SystemExit(0 if live_job() else 1)
