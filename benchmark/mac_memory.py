#!/usr/bin/env python3
"""Measure per-phase memory of the shared texture benchmark on macOS."""
import argparse
import collections
import errno
import json
import math
import os
import platform
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

from mac_compare import CASES, TEXTURE_CASES, fingerprint
from mac_memory_metrics import current_bytes

PHASES = ("baseline", "decoding", "loaded", "released")
COLUMNS = ("rss", "footprint")


def run_case(engine, project, codec, sink, control, iterations, period, directory, compare_texture_apis=False):
    result_path = directory / "result.json"
    marker = directory / "result.json.phase"
    result_path.unlink(missing_ok=True)
    marker.unlink(missing_ok=True)
    args = [
        str(engine), "--config=display.focus_on_show=0", f"--config=compare.codec={codec}", f"--config=compare.sink={sink}",
        "--config=compare.memory=true", f"--config=compare.iterations={iterations}",
        f"--config=compare.output={result_path}",
    ]
    if control:
        args.append("--config=compare.control=true")
    if compare_texture_apis and codec == "avif-native":
        args.append("--config=compare.texture_compare=1")
    args.append(str(project))
    samples = collections.defaultdict(list)
    with subprocess.Popen(args, cwd=project.parent) as proc:
        started = time.monotonic()
        while True:
            child, status, usage = os.wait4(proc.pid, os.WNOHANG)
            if child:
                proc.returncode = os.waitstatus_to_exitcode(status)
                break
            now = time.monotonic()
            if now - started > 60:
                proc.kill()
                raise TimeoutError(f"{codec}/{sink} did not finish")
            try:
                phase = marker.read_text().strip()
            except FileNotFoundError:
                phase = ""
            if phase in PHASES:
                try:
                    rss, footprint = current_bytes(proc.pid)
                except OSError as error:
                    if error.errno != errno.ESRCH:
                        raise
                else:
                    samples[phase].append((now, rss, footprint))
            time.sleep(period)

    result = json.loads(result_path.read_text()) if result_path.exists() else None
    if proc.returncode or not isinstance(result, dict):
        raise RuntimeError(f"{codec}/{sink} failed ({proc.returncode}): {result}")
    if len(result["samples"]) != (0 if control else iterations):
        raise RuntimeError(f"{codec}/{sink} returned an unexpected sample count")
    missing = [phase for phase in PHASES if not samples[phase]]
    if missing:
        raise RuntimeError(f"Missed measurement phase(s): {missing}")
    trace = {phase: [(t - started, rss, footprint) for t, rss, footprint in points] for phase, points in samples.items()}
    return trace, usage.ru_maxrss


def process_metrics(trace):
    def last_window(phase, seconds):
        points = trace[phase]
        return [p for p in points if p[0] >= points[-1][0] - seconds]

    # Exclude startup settling and deferred work immediately after releasing the texture.
    baseline = last_window("baseline", 0.250)
    holding = last_window("loaded", 0.150)
    idle = last_window("released", 0.250)
    burst = trace["decoding"] + trace["loaded"]
    result = {}
    for i, metric in enumerate(COLUMNS, 1):
        before = statistics.median(p[i] for p in baseline)
        peak = max(p[i] for p in burst)
        held = statistics.median(p[i] for p in holding)
        after = statistics.median(p[i] for p in idle)
        result[metric] = {
            "baseline": before, "sampled_peak": peak, "holding": held, "idle": after,
            "peak_delta": peak - before, "holding_delta": held - before, "idle_delta": after - before,
        }
    return result


def summarize(launches):
    summary = {}
    for name in dict.fromkeys(r["case"] for r in launches):
        rows = [r for r in launches if r["case"] == name]
        stats = summary[name] = {}
        for metric in COLUMNS:
            stats[metric] = {}
            for key in rows[0][metric]:
                values = [r[metric][key] for r in rows]
                stats[metric][key] = {"median": statistics.median(values), "min": min(values), "max": max(values)}
        stats["kernel_lifetime_peak_rss_bytes"] = statistics.median(r["kernel_lifetime_peak_rss_bytes"] for r in rows)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--stock-engine", type=Path, help="optional matched no-extension engine for its no-decode baseline")
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--rounds", default=3, type=int)
    parser.add_argument("--compare-texture-apis", action="store_true",
                        help="include avif.load_texture and use matched AVIF resource destinations")
    parser.add_argument("--iterations", default=20, type=int)
    parser.add_argument("--interval-ms", default=5.0, type=float)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--traces", type=Path, help="optional output directory for timestamped raw profiles")
    parser.add_argument("--case", choices=[codec + "/" + sink for codec, sink in CASES + TEXTURE_CASES] + ["extension-control", "stock-control"],
                        help="run a single codec and texture path or control")
    args = parser.parse_args()
    if args.rounds < 1 or args.iterations < 1 or not 0 < args.interval_ms <= 50:
        parser.error("Use positive sample counts and 0 < interval <= 50 ms.")
    engine = args.engine.resolve(strict=True)
    project = args.project.resolve(strict=True)
    codecs = CASES + TEXTURE_CASES if args.compare_texture_apis or args.case else CASES
    cases = [(codec + "/" + sink, engine, codec, sink, False) for codec, sink in codecs]
    cases.append(("extension-control", engine, "avif-native", "gui", True))
    metadata = {
        "os": platform.mac_ver()[0], "arch": platform.machine(),
        "cpu": subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
        "engine_sha256": fingerprint(engine), "iterations": args.iterations, "rounds": args.rounds,
        "requested_interval_ms": args.interval_ms, "compare_texture_apis": args.compare_texture_apis,
    }
    if args.stock_engine:
        stock = args.stock_engine.resolve(strict=True)
        cases.append(("stock-control", stock, "avif-native", "gui", True))
        metadata["stock_engine_sha256"] = fingerprint(stock)
    if args.case:
        cases = [case for case in cases if case[0] == args.case]
        if not cases:
            parser.error("stock-control requires --stock-engine")
    if args.traces:
        args.traces.mkdir(parents=True, exist_ok=True)
    launches = []
    with tempfile.TemporaryDirectory(prefix="avif-macos-memory-") as workdir:
        for i in range(args.rounds):
            offset = i % len(cases)
            for name, executable, codec, sink, control in cases[offset:] + cases[:offset]:
                trace, kernel_peak = run_case(executable, project, codec, sink, control, args.iterations,
                                              args.interval_ms / 1000, Path(workdir), args.compare_texture_apis)
                record = {"case": name, "round": i + 1, **process_metrics(trace),
                          "kernel_lifetime_peak_rss_bytes": kernel_peak}
                points = [p for phase in PHASES for p in trace[phase]]
                gaps = sorted((b[0] - a[0]) * 1000 for a, b in zip(points, points[1:]))
                record["poll_interval_ms"] = {
                    "median": statistics.median(gaps), "p95": gaps[math.ceil(0.95 * len(gaps)) - 1], "max": max(gaps),
                }
                record["phase_samples"] = {p: len(trace[p]) for p in PHASES}
                launches.append(record)
                if args.traces:
                    path = args.traces / f"{i+1}_{name.replace('/', '_')}.json"
                    path.write_text(json.dumps(trace, separators=(",", ":")) + "\n")
                print(f"{i+1}/{args.rounds} {name} sampled peak delta {record['rss']['peak_delta']/2**20:.1f} MiB", flush=True)
    args.output.write_text(json.dumps({"host": metadata, "summary": summarize(launches), "launches": launches}, indent=2) + "\n")


if __name__ == "__main__":
    main()
