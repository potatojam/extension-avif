#!/usr/bin/env python3
"""Relink the web fallback with em++ from the activated Defold Emscripten SDK."""
import argparse
from pathlib import Path
import shutil
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--emxx", default="em++", help="path to the Emscripten C++ compiler")
    parser.add_argument("--audit", action="store_true", help="record archive members, linker map and final WASM function names in build/sidecar-lib")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    codec = root / "extension-avif"
    archives = root / "build/sidecar-lib"
    intermediate = archives / "decoder.wasm"
    output = codec / "res/web/avif/decoder.wasm"
    if not all((archives / name).is_file() for name in ("libavif.a", "libdav1d.a")):
        parser.error("Build the web archives first with tools/build_codecs.py --platform wasm-web --emsdk <path>")
    audit = [
        f"-Wl,--why-extract={archives / 'decoder.members.tsv'}",
        f"-Wl,-Map={archives / 'decoder.map'}", "--emit-symbol-map",
    ] if args.audit else []
    subprocess.run([
        args.emxx, "-Oz", "-flto", "-DNDEBUG",
        "-fno-exceptions", "-fno-rtti",
        str(root / "tools/sidecar_diagnostics.cpp"), str(codec / "src/decode.cpp"), "-I", str(codec / "include"),
        str(archives / "libavif.a"), str(archives / "libdav1d.a"),
        "--no-entry", "-sSTANDALONE_WASM=1", "-sFILESYSTEM=0",
        "-sALLOW_MEMORY_GROWTH=1", "-sINITIAL_MEMORY=2097152", "-sMAXIMUM_MEMORY=536870912",
        "-sSTACK_SIZE=524288", "-sMALLOC=emmalloc",
        "-sMIN_FIREFOX_VERSION=58", "-sMIN_SAFARI_VERSION=110100", "-sMIN_CHROME_VERSION=66",
        "-Wl,--gc-sections", "-Wl,--export=avif_decode_rgba", "-Wl,--export=malloc", "-Wl,--export=free",
        *audit, "-o", str(intermediate),
    ], check=True)
    output.parent.mkdir(exist_ok=True, parents=True)
    shutil.copyfile(intermediate, output)
    output.chmod(0o644)


if __name__ == "__main__":
    main()
