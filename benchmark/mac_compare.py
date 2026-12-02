#!/usr/bin/env python3
"""Run the shared texture benchmark against a macOS Defold release engine."""
import argparse
import hashlib
import json
import math
import platform
import re
import statistics
import subprocess
import tempfile
from pathlib import Path

CASES = (
    ("avif-native", "gui"), ("png-load", "gui"), ("jpeg-load", "gui"),
    ("avif-native", "resource"), ("png-buffer", "resource"), ("jpeg-buffer", "resource"),
)
TEXTURE_CASES = (("texture-native", "gui"), ("texture-native", "resource"))
METRICS = ("decode_ms", "upload_ms", "work_ms", "total_ms")


def fingerprint(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def measure(engine, project, codec, sink, iterations, directory, compare_texture_apis=False, reuse=False):
    result_path = directory / "samples.json"
    result_path.unlink(missing_ok=True)
    command = [
        "/usr/bin/time", "-l", str(engine), "--config=display.focus_on_show=0", f"--config=compare.codec={codec}",
        f"--config=compare.sink={sink}", f"--config=compare.iterations={iterations}",
        f"--config=compare.output={result_path}",
    ]
    if compare_texture_apis and codec == "avif-native":
        command.append("--config=compare.texture_compare=1")
    if reuse:
        command.append("--config=compare.reuse=1")
    command.append(str(project))
    completed = subprocess.run(command, cwd=project.parent, capture_output=True, text=True, timeout=60)
    if completed.returncode != 0 or not result_path.exists():
        error = result_path.read_text() if result_path.exists() else ""
        raise RuntimeError(f"{codec}/{sink} failed ({completed.returncode})\n{error}\n{completed.stdout}\n{completed.stderr}")
    result = json.loads(result_path.read_text())
    if not isinstance(result, dict) or result["codec"] != codec or result["sink"] != sink or len(result["samples"]) != iterations:
        raise ValueError(f"{codec}/{sink} returned an invalid result: {result}")
    # Darwin's /usr/bin/time reports ru_maxrss in bytes.
    peak = re.search(r"^\s*(\d+)\s+maximum resident set size\s*$", completed.stderr, re.MULTILINE)
    if not peak:
        raise ValueError(f"Unable to read maximum resident set size\n{completed.stderr}")
    result["peak_rss_bytes"] = int(peak.group(1))
    return result


def summarize(launches):
    summary = {}
    for codec, sink in dict.fromkeys((r["codec"], r["sink"]) for r in launches):
        case = [r for r in launches if r["codec"] == codec and r["sink"] == sink]
        first = [r["samples"][0] for r in case]
        warm = [s for r in case for s in r["samples"][1:]]
        metrics = [m for m in (*METRICS, "ready_ms") if m in first[0]]
        entry = {
            "first_median": {m: statistics.median(s[m] for s in first) for m in metrics},
            "warm_median": {m: statistics.median(s[m] for s in warm) for m in metrics},
            "warm_p95": {m: sorted(s[m] for s in warm)[math.ceil(len(warm) * 0.95) - 1] for m in metrics},
            "median_peak_rss_bytes": statistics.median(r["peak_rss_bytes"] for r in case),
        }
        summary[f"{codec}/{sink}"] = entry
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True, help="macOS executable built with the AVIF extension")
    parser.add_argument("--project", type=Path, required=True, help="game.projectc built with benchmark/compare/compare.project")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--rounds", default=5, type=int)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--compare-texture-apis", action="store_true",
                      help="include avif.load_texture and give both AVIF resource routes an identical 1x1 target")
    mode.add_argument("--reuse-resource", action="store_true",
                      help="compare both AVIF APIs updating one existing image-sized texture")
    parser.add_argument("--iterations", default=11, type=int, help="first use plus warm samples per process")
    args = parser.parse_args()
    if args.rounds < 1 or args.iterations < 2:
        parser.error("Use at least one round and two iterations")
    engine = args.engine.resolve(strict=True)
    project = args.project.resolve(strict=True)
    metadata = {
        "os": platform.mac_ver()[0], "arch": platform.machine(),
        "cpu": subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
        "engine_sha256": fingerprint(engine),
        "rounds": args.rounds, "iterations": args.iterations,
        "compare_texture_apis": args.compare_texture_apis or args.reuse_resource, "reuse_resource": args.reuse_resource,
    }
    launches = []
    cases = CASES + TEXTURE_CASES if args.compare_texture_apis else CASES
    if args.reuse_resource:
        cases = (("avif-native", "resource"), ("texture-native", "resource"))
    with tempfile.TemporaryDirectory(prefix="avif-macos-") as tmp:
        for i in range(args.rounds):
            offset = i % len(cases)
            for codec, sink in cases[offset:] + cases[:offset]:
                result = measure(engine, project, codec, sink, args.iterations, Path(tmp),
                                 metadata["compare_texture_apis"], args.reuse_resource)
                result["round"] = i + 1
                launches.append(result)
    summary = summarize(launches)
    args.output.write_text(json.dumps({"host": metadata, "summary": summary, "launches": launches}, indent=2) + "\n")
    for case, stats in summary.items():
        median = stats["warm_median"]
        print(f"{case:24} decode {median['decode_ms']:6.3f} ms  upload {median['upload_ms']:6.3f} ms  total {median['total_ms']:6.3f} ms")


if __name__ == "__main__":
    main()
