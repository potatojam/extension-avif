"""Configure LLVM for a static MSVC build using the target SDK and CRT."""
import os
from pathlib import Path
import shutil
import subprocess
import sys


def windows_toolchain(target, args):
    def tool(name):
        suffix = ".exe" if sys.platform == "win32" else ""
        path = args.llvm / (name + suffix) if args.llvm else shutil.which(name)
        if not path or not Path(path).is_file():
            raise ValueError(f"Windows builds require {name}; add LLVM to PATH or pass --llvm /path/to/llvm/bin")
        # LLVM tools can be symlinks whose names select the command-line dialect.
        return Path(path).absolute().as_posix()

    msvc = args.windows_msvc or Path(os.environ.get("VCToolsInstallDir", os.environ.get("WINDOWS_MSVC_DIR", "")))
    sdk = args.windows_sdk or Path(os.environ.get("WindowsSdkDir", os.environ.get("WINDOWS_SDK_DIR", "")))
    version = args.windows_sdk_version or os.environ.get("WindowsSDKVersion", os.environ.get("WINDOWS_SDK_VERSION", "")).rstrip("/\\")
    if not version and (sdk / "Include").is_dir():
        versions = [p.name for p in (sdk / "Include").iterdir() if (p / "ucrt/stdio.h").is_file()]
        if versions:
            version = max(versions, key=lambda v: tuple(int(n) for n in v.split(".")))
    if not (msvc / "include/vcruntime.h").is_file() or not (sdk / "Include" / version / "ucrt/stdio.h").is_file():
        raise ValueError("Pass --windows-msvc /path/to/VC/Tools/MSVC/version and --windows-sdk /path/to/WindowsKits/10")
    if not args.no_asm and not shutil.which("nasm"):
        raise ValueError("Windows x86-64 decoding requires NASM 2.14+ on PATH")

    clang, clangxx, ar, rc = tool("clang"), tool("clang++"), tool("llvm-ar"), tool("llvm-rc")
    linker = args.windows_linker.absolute().as_posix() if args.windows_linker else tool("lld-link")
    if not Path(linker).is_file() or Path(linker).name not in ("lld-link", "lld-link.exe"):
        raise ValueError("--windows-linker must point to an existing lld-link executable")
    includes = [msvc / "include"] + [sdk / "Include" / version / part for part in ("ucrt", "shared", "um", "winrt")]
    libraries = [msvc / "lib/x64"] + [sdk / "Lib" / version / part / "x64" for part in ("ucrt", "um")]
    includes = [p.resolve().as_posix() for p in includes]
    link_args = ["-L" + p.resolve().as_posix() for p in libraries]
    # The GNU-style driver accepts absolute Unix paths such as /Users/...;
    # clang-cl interprets those paths as its /U (undefine) option.
    compile_args = ["--target=x86_64-pc-windows-msvc", "-fms-runtime-lib=static"]
    for path in includes:
        compile_args.extend(["-isystem", path])
    compiler, compilerxx = [clang, *compile_args], [clangxx, *compile_args]
    # Match Defold's static CRT and MSVC ABI. Do not require AVX on the host CPU;
    # dav1d's NASM implementations select supported instructions at runtime.
    flags = "-fms-runtime-lib=static " + " ".join('-isystem "' + p + '"' for p in includes)
    values = {
        "CMAKE_SYSTEM_NAME": "Windows", "CMAKE_SYSTEM_PROCESSOR": "AMD64",
        "CMAKE_C_COMPILER": clang, "CMAKE_CXX_COMPILER": clangxx,
        "CMAKE_C_COMPILER_TARGET": "x86_64-pc-windows-msvc",
        "CMAKE_CXX_COMPILER_TARGET": "x86_64-pc-windows-msvc",
        "CMAKE_AR": ar, "CMAKE_LINKER": linker, "CMAKE_RC_COMPILER": rc,
        "CMAKE_MSVC_RUNTIME_LIBRARY": "MultiThreaded",
        "CMAKE_TRY_COMPILE_TARGET_TYPE": "STATIC_LIBRARY",
        "CMAKE_C_FLAGS_INIT": flags, "CMAKE_CXX_FLAGS_INIT": flags,
        "CMAKE_EXE_LINKER_FLAGS_INIT": "-fuse-ld=lld " + " ".join('"' + p + '"' for p in link_args),
    }
    cmake = target / "windows.cmake"
    cmake.write_text("\n".join(f"set({key} [=[{value}]=])" for key, value in values.items()) + "\n")
    return compiler, compilerxx, ar, linker, link_args, cmake


def compact_windows_archives(ext, target, compiler, ar, artifacts):
    """Keep the Windows AVIF and libyuv functions used by the decoder.

    Defold 1.14.1 links with debug symbols. The default MSVC linker behavior in
    this configuration retains unreferenced COMDATs from selected objects.
    Remove them while building the codec so consumers can use their normal
    linker settings and receive ordinary machine-code .lib files.
    """
    archive_tool = Path(ar)

    def llvm(name):
        return archive_tool.with_name(name + archive_tool.suffix)

    compact = target / "compact"
    compact.mkdir(exist_ok=True)
    probe = compact / "imports.obj"
    subprocess.run([*compiler, "-std=c++11", "-Os", "-I", ext / "include",
                    "-c", ext / "src/decode.cpp", "-o", probe], check=True)
    nm = llvm("llvm-nm")
    imports = set(subprocess.check_output([nm, "-j", "--undefined-only", probe], text=True).split())

    result = []
    for source, name in artifacts:
        if name == "dav1d.lib":  # Includes CPU-dispatched NASM objects.
            result.append((source, name))
            continue
        merged = compact / (source.stem + ".bc")
        reduced = merged.with_suffix(".reduced.bc")
        obj = compact / (Path(name).stem + ".obj")
        subprocess.run([llvm("llvm-link"), source, "-o", merged], check=True)
        definitions = set(subprocess.check_output([nm, "-j", "--defined-only", merged], text=True).split())
        roots = sorted(imports & definitions)
        if not roots:
            raise ValueError(f"No decoder imports found in {source}")
        subprocess.run([llvm("opt"), "--passes=internalize,globaldce",
                        "--internalize-public-api-list=" + ",".join(roots),
                        merged, "-o", reduced], check=True)
        subprocess.run([llvm("llc"), "-O=2", "--function-sections", "--data-sections",
                        "--filetype=obj", reduced, "-o", obj], check=True)
        archive = compact / name
        subprocess.run([ar, "rcsD", archive, obj], check=True)
        result.append((archive, name))
    return result
