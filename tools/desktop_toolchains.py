"""Linux compiler settings and ELF decoder archive generation."""
from pathlib import Path
import platform as host
import shlex
import shutil
import subprocess
import sys


def linux_toolchain(platform, target, args):
    cpu = {"x86_64-linux": "x86_64", "arm64-linux": "aarch64"}[platform]
    machine = {"system": "linux", "cpu_family": cpu, "cpu": cpu, "endian": "little"}
    cmake = ["-DCMAKE_POSITION_INDEPENDENT_CODE=ON"]
    if not args.zig and sys.platform == "linux" and host.machine() == cpu:
        return "cc", "c++", "ar", shutil.which("strip"), machine, cmake

    zig = shutil.which(str(args.zig or "zig"))
    if not zig:
        raise ValueError(f"Building {platform} on this host requires --zig /path/to/zig")
    # Pin a glibc ABI baseline rather than inheriting the builder's host libc.
    triple = f"{cpu}-linux-gnu.2.27"
    c, cpp = ([zig, driver, "-target", triple] for driver in ("cc", "c++"))

    def llvm_tool(name):
        executable = name + (".exe" if sys.platform == "win32" else "")
        tool = args.llvm / executable if args.llvm else shutil.which(executable)
        if not tool or not Path(tool).is_file():
            raise ValueError(f"Linux cross-builds require {name} on PATH or --llvm /path/to/llvm/bin")
        return str(Path(tool).absolute())

    ar, ranlib, strip = (llvm_tool(name) for name in ("llvm-ar", "llvm-ranlib", "llvm-strip"))
    # libyuv passes Clang architecture names such as armv8.2-a+dotprod+i8mm.
    # zig c++ interprets -march as a Zig CPU model instead. Use Zig's Clang
    # frontend directly with the same target headers for these static objects.
    # libyuv uses C headers and the C ABI, with no C++ standard library.
    probe = subprocess.run([*c, "-E", "-v", "-x", "c", "-"],
                           input="", capture_output=True, text=True, check=True)
    paths = probe.stderr.split("#include <...> search starts here:\n", 1)[1]
    paths = paths.split("End of search list.", 1)[0].splitlines()
    include_flags = ["-nostdinc"]
    for path in paths:
        include_flags.extend(["-isystem", path.strip()])
    cmake.extend([
        "-DCMAKE_SYSTEM_NAME=Linux", f"-DCMAKE_SYSTEM_PROCESSOR={cpu}",
        f"-DCMAKE_C_COMPILER={zig}", f"-DCMAKE_C_COMPILER_ARG1=cc -target {triple}",
        f"-DCMAKE_CXX_COMPILER={zig}", f"-DCMAKE_CXX_COMPILER_ARG1=clang --target={cpu}-linux-gnu",
        f"-DCMAKE_CXX_FLAGS={shlex.join(include_flags)}",
        f"-DCMAKE_AR={ar}", f"-DCMAKE_RANLIB={ranlib}",
        "-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY",
    ])
    return c, cpp, ar, strip, machine, cmake


def build_elf_archive(ext, target, archives, cpp, ar, strip, *, ndk_bin=None):
    """Keep the ELF sections reachable from the adapter's actual codec calls."""
    compiler = cpp if isinstance(cpp, list) else [cpp]
    if ndk_bin is not None:
        suffix = Path(ar).suffix
        linker = [ndk_bin / ("ld.lld" + suffix)]
        nm = ndk_bin / ("llvm-nm" + suffix)
    elif isinstance(cpp, list):  # Zig supplies the cross linker for both Linux CPU targets.
        linker = [cpp[0], "ld.lld"]
        nm = Path(ar).with_name("llvm-nm" + Path(ar).suffix)
    else:
        linker = [shutil.which("ld.lld") or "ld"]
        nm = "nm"

    probe = target / "avif-imports.o"
    subprocess.run([*compiler, "-std=c++11", "-Os", "-fPIC", "-fno-exceptions", "-fno-rtti",
                    "-I", ext / "include", "-c", ext / "src/decode.cpp", "-o", probe], check=True)

    def symbols(kind, objects):
        names = subprocess.check_output([nm, "-g", "-j", kind, *objects], text=True)
        return set(names.splitlines())

    roots = symbols("--undefined-only", [probe]) & symbols("--defined-only", archives)
    if not roots:
        raise ValueError(f"No decoder entry points found in {probe}")
    obj = target / "avif-decoder.o"
    subprocess.run([*linker, "-r", "--gc-sections",
                    *["--undefined=" + name for name in sorted(roots)],
                    "--start-group", *archives, "--end-group", "-o", obj], check=True)
    if ndk_bin is not None:
        # A shared Android engine would otherwise export the codec's internal entry points.
        objcopy = ndk_bin / ("llvm-objcopy" + suffix)
        subprocess.run([objcopy, *["--keep-global-symbol=" + name for name in sorted(roots)], obj], check=True)
    # Older NDK llvm-strip rejects --discard-all on local names referenced by relocations.
    strip_args = ["--strip-unneeded"] if ndk_bin is not None else ["--strip-debug", "--discard-all"]
    subprocess.run([strip or "strip", *strip_args, obj], check=True)
    archive = target / "libavifdecoder.a"
    subprocess.run([ar, "rcsD", archive, obj], check=True)
    return archive
