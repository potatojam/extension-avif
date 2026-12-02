#!/usr/bin/env python3
"""Sample the macOS renderer and GPU processes independently of Chrome and its JS thread."""
import json
import select
import statistics
import sys
import time

from mac_memory_metrics import current_bytes


def describe(rows):
    if not rows:
        raise ValueError("Phase ended without a sample")
    gaps = [(b[0] - a[0]) / 1e6 for a, b in zip(rows, rows[1:])]
    result = {"samples": len(rows), "duration_ms": round((rows[-1][0] - rows[0][0]) / 1e6, 3),
              "median_interval_ms": round(statistics.median(gaps), 3) if gaps else None,
              "max_interval_ms": round(max(gaps), 3) if gaps else None}
    for role, index in (("renderer", 1), ("gpu", 3)):
        result[role] = {}
        for metric, column in (("rss", index), ("footprint", index + 1)):
            values = [row[column] for row in rows]
            result[role][metric] = {"median": int(statistics.median(values)), "peak": max(values)}
    return result


def main():
    renderer, gpu = map(int, sys.argv[1:])
    current_bytes(renderer)
    current_bytes(gpu)
    print("ready", flush=True)
    records = {}
    phase = None
    while True:
        readable, _, _ = select.select([sys.stdin], [], [], 0.001)
        if readable:
            cmd = sys.stdin.readline().strip()
            if not cmd:
                return
            if cmd == "done":
                print(json.dumps({key: describe(rows) for key, rows in records.items()}), flush=True)
                return
            phase = cmd
            records[phase] = []
            print(phase, flush=True)
        if phase:
            records[phase].append((time.monotonic_ns(), *current_bytes(renderer), *current_bytes(gpu)))


if __name__ == "__main__":
    main()
