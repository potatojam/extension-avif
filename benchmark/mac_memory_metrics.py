"""Current RSS and physical footprint for a locally owned macOS process, in bytes."""
import ctypes
import os


class UsageInfoV0(ctypes.Structure):
    _fields_ = [
        ("uuid", ctypes.c_uint8 * 16),
        *((name, ctypes.c_uint64) for name in (
            "user_time", "system_time", "pkg_idle_wkups", "interrupt_wkups", "pageins",
            "wired_size", "resident_size", "phys_footprint", "proc_start_abstime", "proc_exit_abstime",
        )),
    ]


_proc_pid_rusage = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True).proc_pid_rusage
_proc_pid_rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.POINTER(UsageInfoV0)]
_proc_pid_rusage.restype = ctypes.c_int


def current_bytes(pid):
    """Return (resident bytes, physical footprint bytes) for pid."""
    usage = UsageInfoV0()
    if _proc_pid_rusage(pid, 0, ctypes.byref(usage)) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), str(pid))
    return usage.resident_size, usage.phys_footprint
