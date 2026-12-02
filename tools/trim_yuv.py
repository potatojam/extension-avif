"""Keep libyuv translation units needed for planar YUV to RGBA in native archives."""
from pathlib import Path
import subprocess
import sys


def trim_yuv(archive, ar):
    # convert_argb dispatches to CPU-specific row and scale kernels. Some of its
    # sibling functions also reference planar_functions. Keep those object-level
    # dependencies so linkers can resolve the archive before dead-code removal.
    common = {"convert_argb", "cpu_id", "planar_functions"}
    kernels = {"any", "common", "gcc", "win", "neon", "neon64", "sve", "sme"}
    keep = common | {f"{group}_{kernel}" for group in ("row", "scale") for kernel in kernels}
    members = subprocess.check_output([ar, "-t", archive], text=True).splitlines()
    sources = {}
    for member in members:
        # CMake uses name.cc.o with Unix toolchains and name.cc.obj with MSVC.
        name = Path(member.replace("\\", "/")).name
        sources[member] = name.partition(".")[0]
    required = common | {"row_common", "scale_common"}
    if not required.issubset(sources.values()):
        raise ValueError(f"Unexpected libyuv object names in {archive}")
    remove = [member for member, source in sources.items() if source not in keep]
    if remove:
        subprocess.run([ar, "-d", archive, *remove], check=True)
        subprocess.run([ar, "-s", archive], check=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: trim_yuv.py ARCHIVE AR")
    trim_yuv(Path(sys.argv[1]), sys.argv[2])
