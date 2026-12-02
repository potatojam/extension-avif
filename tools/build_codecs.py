#!/usr/bin/env python3
"""Build the pinned AVIF codecs with CMake, Ninja, Meson 1.12.1 and Python 3.12+.

Android requires --ndk, web requires --emsdk, Apple platforms require Xcode.
Use --help for desktop toolchain options. Both HTML5 engines load the same
standalone fallback. Its intermediate archives go in build/sidecar-lib.
"""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import venv

from trim_yuv import trim_yuv

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "build/avif-codecs"
EXT = ROOT / "extension-avif"
SOURCES = {
    "libavif": ("https://codeload.github.com/AOMediaCodec/libavif/tar.gz/refs/tags/v1.4.2",
                "2b645287340ba5a631d268b551dc2d72bd73ac33335962dd36dcdb6d8366921d"),
    "dav1d": ("https://codeload.github.com/videolan/dav1d/tar.gz/refs/tags/1.5.4",
              "a1d5b63d2d38ec9bd03acf643caa51fa22edd1e89c5a109c4807717216bbec07"),
}
LIBYUV_REV = "644251f252a84bf8ce91ff0aca86a9b16b069ab8"
LIBYUV_REPO = "https://chromium.googlesource.com/libyuv/libyuv"
ANDROID_TARGETS = {
    "armv7-android": ("armv7a-linux-androideabi", "armeabi-v7a", "arm", "armv7"),
    "arm64-android": ("aarch64-linux-android", "arm64-v8a", "aarch64", "aarch64"),
    "x86_64-android": ("x86_64-linux-android", "x86_64", "x86_64", "x86_64"),
}
WEB_TARGET = "wasm-web"


def run(command, env=None):
    command = [str(part) for part in command]
    subprocess.run(command, env=env, check=True)


def source(name):
    url, expected = SOURCES[name]
    archive = WORK / f"{name}.tar.gz"
    if not archive.exists():
        run(["curl", "--fail", "--location", "--silent", "--show-error", "--output", archive, url])
    actual = hashlib.sha256(archive.read_bytes()).hexdigest()
    if actual != expected:
        raise ValueError(f"Source checksum mismatch for {archive}: {actual}")
    directory = WORK / "src" / name
    if not directory.exists():
        directory.mkdir(parents=True)
        with tarfile.open(archive) as tar:
            for member in tar.getmembers():
                parts = Path(member.name).parts[1:]
                if not parts:
                    continue
                member.name = str(Path(*parts))
                tar.extract(member, directory, filter="data")
    return directory


def libyuv_source():
    # git fetch verifies the immutable revision, independent of how the remote
    # service packages its tar.gz files. Also accept the known archive offline.
    archive = WORK / "libyuv.tar.gz"
    directory = WORK / "src" / ("libyuv-" + LIBYUV_REV)
    if directory.exists():
        return directory
    if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != (
        "ccdc911c867f24a94a4eabea293b10f845e806ee37d27504fbd3ad249b5bd7ee"
    ):
        git_dir = WORK / "libyuv-git"
        run(["git", "init", "--quiet", git_dir])
        run(["git", "-C", git_dir, "fetch", "--depth=1", LIBYUV_REPO, LIBYUV_REV])
        archive = WORK / "libyuv.tar"
        run(["git", "-C", git_dir, "archive", "--output", archive, LIBYUV_REV])
    directory.mkdir(parents=True)
    with tarfile.open(archive) as tar:
        tar.extractall(directory, filter="data")
    return directory


def web_dav1d(source, target):
    # This private copy is shared by the two web engines. Each call to
    # dav1d_open uses one task and one frame context, including for tiled AVIF.
    directory = target / "dav1d-src"
    if not directory.exists():
        shutil.copytree(source, directory)
    edits = {
        "meson.build": [("thread_dependency = dependency('threads')", "thread_dependency = declare_dependency()")],
        # A one-bit count lets the C compiler discard branches for two or more
        # threads across translation units. Dav1dContext is opaque to libavif.
        "src/internal.h": [("    unsigned n_fc;", "    unsigned n_fc : 1;"),
                           ("    unsigned n_tc;", "    unsigned n_tc : 1;")],
        "src/lib.c": [
            ("    pthread_attr_t thread_attr;",
             "    validate_input_or_ret(s->n_threads == 1 && s->max_frame_delay == 1, DAV1D_ERR(EINVAL));\n"
             "    pthread_attr_t thread_attr;"),
            ("    get_num_threads(c, s, &c->n_tc, &c->n_fc);", "    c->n_tc = c->n_fc = 1;"),
        ],
    }
    for relative, replacements in edits.items():
        text = (source / relative).read_text()
        for before, after in replacements:
            if text.count(before) != 1:
                raise ValueError(f"Review standalone WASM changes against the pinned dav1d {relative}")
            text = text.replace(before, after)
        path = directory / relative
        if path.read_text() != text:
            path.write_text(text)
    return directory


def build(platform, sources, meson, args):
    target = WORK / platform
    target.mkdir(parents=True, exist_ok=True)
    prefix = target / "prefix"
    env = dict(os.environ)
    env["PKG_CONFIG_LIBDIR"] = str(prefix / "lib/pkgconfig")
    cmake_args, meson_args = [], []
    extra_binaries, link_args = {}, []
    install_args = []
    install_prefix = prefix.as_posix()
    strip = shutil.which("strip")
    windows = platform == "x86_64-win32"
    lib_prefix, lib_suffix = ("", ".lib") if windows else ("lib", ".a")
    optimization = "-Oz" if platform == WEB_TARGET else "-Os"
    common_cflags = optimization + " -DNDEBUG -ffunction-sections -fdata-sections"
    if platform in ANDROID_TARGETS:
        ndk = (args.ndk or Path(os.environ.get("ANDROID_NDK_HOME", ""))).resolve()
        if not (ndk / "build/cmake/android.toolchain.cmake").exists():
            raise ValueError("Pass --ndk /path/to/android-ndk or set ANDROID_NDK_HOME")
        host = {"darwin": "darwin-x86_64", "linux": "linux-x86_64", "win32": "windows-x86_64"}[sys.platform]
        binary = ndk / "toolchains/llvm/prebuilt" / host / "bin"
        triple, abi, family, cpu = ANDROID_TARGETS[platform]
        suffix = ".exe" if sys.platform == "win32" else ""
        target_arg = f"--target={triple}21"
        c = [(binary / f"clang{suffix}").as_posix(), target_arg]
        cpp = [(binary / f"clang++{suffix}").as_posix(), target_arg]
        ar, strip = binary / f"llvm-ar{suffix}", binary / f"llvm-strip{suffix}"
        machine = {"system": "android", "cpu_family": family, "cpu": cpu, "endian": "little"}
        cmake_args = [f"-DCMAKE_TOOLCHAIN_FILE={ndk.as_posix()}/build/cmake/android.toolchain.cmake",
                      f"-DANDROID_ABI={abi}", "-DANDROID_PLATFORM=android-21", "-DANDROID_STL=c++_static"]
    elif platform == WEB_TARGET:
        # Leave LLVM bitcode in both intermediate archives so the standalone
        # decoder link can remove dead code across the library boundary.
        common_cflags += " -flto"
        emsdk = args.emsdk or Path(os.environ.get("EMSDK", str(WORK / "emsdk-4.0.6")))
        emsdk = emsdk.resolve()
        binary = emsdk / "upstream/emscripten"
        suffix = ".bat" if sys.platform == "win32" else ""
        c, cpp, ar = (binary / (name + suffix) for name in ("emcc", "em++", "emar"))
        if not c.is_file():
            raise ValueError("Pass --emsdk /path/to/emsdk with Emscripten 4.0.6 installed and activated")
        strip = None
        env["PATH"] = str(Path(sys.executable).parent) + os.pathsep + env["PATH"]
        env["EM_CONFIG"] = str(emsdk / ".emscripten")
        machine = {"system": "emscripten", "cpu_family": "wasm32", "cpu": "wasm32", "endian": "little"}
        cmake_args = [f"-DCMAKE_TOOLCHAIN_FILE={binary.as_posix()}/cmake/Modules/Platform/Emscripten.cmake",
                      f"-DCMAKE_PROJECT_INCLUDE={(ROOT / 'tools/sidecar.cmake').as_posix()}"]
        # Also pass c_args on reconfigure. Meson caches the flags read from a
        # cross file on the initial setup, including older non-LTO builds.
        meson_args.append("-Dc_args=" + common_cflags)
        sources = dict(sources)
        sources["dav1d"] = web_dav1d(sources["dav1d"], target)
    elif platform.endswith("-linux"):
        from desktop_toolchains import linux_toolchain
        c, cpp, ar, strip, machine, cmake_args = linux_toolchain(platform, target, args)
    elif windows:
        from windows_toolchain import windows_toolchain
        c, cpp, ar, linker, link_args, toolchain = windows_toolchain(target, args)
        strip = None
        machine = {"system": "windows", "cpu_family": "x86_64", "cpu": "x86_64", "endian": "little"}
        # Generate COFF without debug records. Stripping the archive afterward
        # can invalidate .llvm_addrsig symbol indices for /OPT:REF links.
        meson_args.extend(["-Db_vscrt=mt", "-Ddebug=false"])
        # Clang's MSVC-target driver resolves lld-link via PATH; an absolute
        # -fuse-ld path is interpreted as a target-prefixed program name.
        env["PATH"] = str(Path(linker).parent) + os.pathsep + env["PATH"]
        extra_binaries = {"c_ld": "lld", "cpp_ld": "lld"}
        cmake_args = [f"-DCMAKE_TOOLCHAIN_FILE={toolchain}"]
    elif platform.endswith("-ios"):
        if sys.platform != "darwin":
            raise ValueError("iOS libraries must be built on macOS with Xcode")
        simulator = platform == "arm64_sim-ios"
        sdk_name = "iphonesimulator" if simulator else "iphoneos"
        sdk = subprocess.check_output(["xcrun", "--sdk", sdk_name, "--show-sdk-path"], text=True).strip()
        c, cpp, ar = shutil.which("clang"), shutil.which("clang++"), shutil.which("ar")
        triple = "arm64-apple-ios13.0" + ("-simulator" if simulator else "")
        link_args = ["-target", triple, "-isysroot", sdk]
        common_cflags += " " + " ".join(link_args)
        machine = {"system": "darwin", "cpu_family": "aarch64", "cpu": "aarch64", "endian": "little"}
        cmake_args = ["-DCMAKE_SYSTEM_NAME=iOS", "-DCMAKE_SYSTEM_PROCESSOR=arm64", "-DCMAKE_OSX_ARCHITECTURES=arm64",
                      f"-DCMAKE_OSX_SYSROOT={sdk}", "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0"]
    else:
        if sys.platform != "darwin":
            raise ValueError("macOS libraries must be built on macOS")
        c, cpp = shutil.which("clang"), shutil.which("clang++")
        ar = shutil.which("ar")
        arch = "x86_64" if platform == "x86_64-osx" else "arm64"
        cpu = "x86_64" if arch == "x86_64" else "aarch64"
        machine = {"system": "darwin", "cpu_family": cpu, "cpu": cpu, "endian": "little"}
        link_args = ["-arch", arch, "-mmacosx-version-min=11.0"]
        common_cflags += " " + " ".join(link_args)
        cmake_args = [f"-DCMAKE_OSX_ARCHITECTURES={arch}", "-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0"]
        if arch == "x86_64":
            cmake_args += ["-DCMAKE_SYSTEM_NAME=Darwin", "-DCMAKE_SYSTEM_PROCESSOR=x86_64"]
    if sys.platform == "win32" and machine["system"] in ("android", "emscripten"):
        # Meson expects a target-side POSIX prefix. Stage the files on the host drive.
        install_prefix = "/"
        install_args = ["--destdir", prefix.as_posix()]
    # Meson's minsize preset does not turn on dav1d's default if-release trim.
    # Remove redundant DSP kernels only when this target uses native assembly.
    native_asm = "true" if platform != WEB_TARGET and not args.no_asm else "false"
    meson_args.extend(["-Denable_asm=" + native_asm, "-Dtrim_dsp=" + native_asm])
    cross = target / "cross.ini"
    binaries = {"c": c, "cpp": cpp, "ar": ar, **extra_binaries}
    if strip:
        binaries["strip"] = strip
    text = "[binaries]\n" + "\n".join(
        f"{key} = {value.as_posix() if isinstance(value, Path) else value!r}" for key, value in binaries.items())
    text += "\n[host_machine]\n" + "\n".join(f"{key} = {value!r}" for key, value in machine.items())
    text += "\n[properties]\nneeds_exe_wrapper = true\n[built-in options]\nc_args = " + repr(common_cflags.split()) + "\n"
    text += "c_link_args = " + repr(link_args) + "\n"
    cross.write_text(text)
    davbuild = target / "dav1d-build"
    configure = [meson, "setup", davbuild, sources["dav1d"], f"--cross-file={cross}",
                 f"--prefix={install_prefix}", "--libdir=lib", "--default-library=static", "--buildtype=minsize",
                 "-Dbitdepths=8,16", "-Db_staticpic=true", "-Dlogging=false", "-Denable_tools=false", "-Denable_tests=false",
                 "-Denable_examples=false", "-Denable_docs=false", *meson_args]
    if (davbuild / "build.ninja").exists():
        configure.append("--reconfigure")
    run(configure, env)
    run([meson, "compile", "-C", davbuild, "-j", args.jobs], env)
    run([meson, "install", "-C", davbuild, *install_args], env)
    avbuild = target / "avif-build"
    # Windows' regular linker retains unrelated functions from the same COFF
    # object. Build AVIF/YUV as temporary IR, then emit decoder-only machine code.
    codec_flags = common_cflags + (" -flto=full" if windows else "")
    avif_flags = codec_flags
    if platform != WEB_TARGET:
        avif_flags += ' -include "' + (ROOT / "tools/avif_scale_namespace.h").as_posix() + '"'
    run(["cmake", "-S", sources["libavif"], "-B", avbuild, "-G", "Ninja",
         "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_SHARED_LIBS=OFF", *cmake_args,
         f"-DCMAKE_C_FLAGS_RELEASE={avif_flags}", f"-DCMAKE_CXX_FLAGS_RELEASE={avif_flags}",
         "-DAVIF_CODEC_DAV1D=SYSTEM", f"-DDAV1D_LIBRARY={prefix}/lib/libdav1d.a",
         f"-DDAV1D_INCLUDE_DIR={prefix}/include", "-DAVIF_LIBYUV=OFF",
         "-DAVIF_CODEC_AOM=OFF", "-DAVIF_CODEC_LIBGAV1=OFF", "-DAVIF_CODEC_RAV1E=OFF",
         "-DAVIF_CODEC_SVT=OFF", "-DAVIF_CODEC_AVM=OFF", "-DAVIF_LIBSHARPYUV=OFF",
         "-DAVIF_BUILD_APPS=OFF", "-DAVIF_BUILD_TESTS=OFF", "-DAVIF_BUILD_EXAMPLES=OFF",
         "-DAVIF_ZLIBPNG=OFF", "-DAVIF_JPEG=OFF", "-DAVIF_LIBXML2=OFF"], env)
    run(["cmake", "--build", avbuild, "--target", "avif", "-j", args.jobs], env)
    output = ROOT / "build/sidecar-lib" if platform == WEB_TARGET else EXT / "lib" / platform
    output.mkdir(parents=True, exist_ok=True)
    artifacts = [(avbuild / f"{lib_prefix}avif_internal{lib_suffix}", f"{lib_prefix}avif{lib_suffix}"),
                              (prefix / "lib/libdav1d.a", f"{lib_prefix}dav1d{lib_suffix}")]
    if platform != WEB_TARGET:
        # Only the native adapter uses libyuv. libavif uses its own portable
        # conversion on every target, so libavif itself never requires libyuv.
        yuv_build = target / "libyuv-build"
        run(["cmake", "-S", sources["libyuv"], "-B", yuv_build, "-G", "Ninja",
             *cmake_args, "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_DISABLE_FIND_PACKAGE_JPEG=TRUE",
             f"-DCMAKE_C_FLAGS_RELEASE={codec_flags}", f"-DCMAKE_CXX_FLAGS_RELEASE={codec_flags}"], env)
        run(["cmake", "--build", yuv_build, "--target", "yuv", "-j", args.jobs], env)
        artifacts.append((yuv_build / f"{lib_prefix}yuv{lib_suffix}", f"{lib_prefix}yuv{lib_suffix}"))
    if windows:
        from windows_toolchain import compact_windows_archives
        artifacts = compact_windows_archives(EXT, target, cpp, ar, artifacts)
    if platform.endswith("-linux") or platform in ANDROID_TARGETS:
        from desktop_toolchains import build_elf_archive
        archive = build_elf_archive(EXT, target, [path for path, _ in artifacts], cpp, ar, strip,
                                    ndk_bin=binary if platform in ANDROID_TARGETS else None)
        shutil.copyfile(archive, output / archive.name)
        for _, name in artifacts:
            (output / name).unlink(missing_ok=True)  # Replaces older separate codec archives.
        print(f"AVIF library ready: {output / archive.name}", flush=True)
        return
    for source_file, name in artifacts:
        destination = output / name
        shutil.copyfile(source_file, destination)
        if strip:
            run([strip, "-S" if platform.endswith(("-osx", "-ios")) else "--strip-debug", destination])
        if source_file.parent == avbuild and platform.endswith(("-osx", "-ios")):
            # Upstream's static library includes its AVIF container writer even
            # when all encoder backends are off. No decoder object needs it.
            run([ar, "-d", destination, "write.c.o"])
        if source_file.parent.name == "libyuv-build":
            trim_yuv(destination, ar)
    print(f"AVIF libraries ready: {output}", flush=True)


def main():
    global WORK
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", nargs="+", choices=[*ANDROID_TARGETS, WEB_TARGET, "arm64-osx", "x86_64-osx", "arm64-ios", "arm64_sim-ios", "x86_64-win32", "x86_64-linux", "arm64-linux"], required=True)
    parser.add_argument("--ndk", type=Path)
    parser.add_argument("--emsdk", type=Path)
    parser.add_argument("--llvm", type=Path, help="LLVM bin directory (clang, clang++, llvm-ar, lld-link, llvm-rc)")
    parser.add_argument("--windows-msvc", type=Path, help="VC/Tools/MSVC/version directory")
    parser.add_argument("--windows-sdk", type=Path, help="WindowsKits/10 directory")
    parser.add_argument("--windows-sdk-version", help="SDK version; defaults to the newest installed headers")
    parser.add_argument("--windows-linker", type=Path, help="Override the lld-link executable")
    parser.add_argument("--work", type=Path, default=WORK, help="Cache for downloads and intermediate builds")
    parser.add_argument("--meson", type=Path, help="Use an existing Meson executable")
    parser.add_argument("--no-asm", action="store_true", help="Allow a portable C-only dav1d build on native targets")
    parser.add_argument("--zig", type=Path, help="Zig executable for cross-compiling the Linux archives")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    WORK = args.work.resolve()
    WORK.mkdir(parents=True, exist_ok=True)
    python = WORK / ("venv/Scripts/python.exe" if sys.platform == "win32" else "venv/bin/python")
    if not args.meson and not python.exists():
        venv.EnvBuilder(with_pip=True).create(python.parent.parent)
    meson = args.meson.resolve() if args.meson else python.parent / ("meson.exe" if sys.platform == "win32" else "meson")
    if not args.meson and not meson.exists():
        run([python, "-m", "pip", "install", "--disable-pip-version-check", "meson==1.12.1"])
    sources = {name: source(name) for name in SOURCES}
    if any(p != WEB_TARGET for p in args.platform):
        sources["libyuv"] = libyuv_source()
    (EXT / "include/avif").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(sources["libavif"] / "include/avif/avif.h", EXT / "include/avif/avif.h")
    licenses = EXT / "res/common/licenses/avif"
    licenses.mkdir(parents=True, exist_ok=True)
    for name in sources:
        src = sources[name] / ("COPYING" if name == "dav1d" else "LICENSE")
        shutil.copyfile(src, licenses / f"{name}.txt")
    if "libyuv" in sources:
        header_dir = EXT / "include/libyuv"
        header_dir.mkdir(parents=True, exist_ok=True)
        for header in ("basic_types.h", "convert_argb.h", "rotate.h", "scale.h"):
            shutil.copyfile(sources["libyuv"] / "include/libyuv" / header, header_dir / header)
        shutil.copyfile(sources["libyuv"] / "PATENTS", licenses / "libyuv-patents.txt")
    for platform in args.platform:
        build(platform, sources, meson, args)


if __name__ == "__main__":
    main()
