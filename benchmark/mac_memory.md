# macOS memory during repeated texture creation

Twenty sequential replacements of the 768 × 576 AVIF raised the Defold game's sampled peak RSS by **10.8 MiB for GUI textures** and **10.3 MiB for game-object texture resources**. PNG raised it by 11.6 and 11.4 MiB respectively. The ranges overlapped across fresh launches. The untouched stock and AVIF-enabled engines both started around 93 MiB RSS on this machine.

## Resident set size

MiB, Apple M1 Max, macOS 27.0.1, Defold 1.14.1 release, Metal. Each row gives the median of three fresh process launches. Brackets give the minimum and maximum of the three within-launch peak deltas. The last two columns are also changes from that run’s pre-decode baseline.

| Method | Baseline RSS | Peak RSS | Peak increase [range] | Holding final texture | Two seconds after release |
| --- | ---: | ---: | ---: | ---: | ---: |
| AVIF → GUI | 92.6 | 103.4 | +10.8 [10.5–12.9] | +7.8 | +7.9 |
| PNG · `image.load` → GUI | 93.2 | 104.9 | +11.6 [11.2–11.7] | +6.7 | +6.7 |
| JPEG · `image.load` → GUI | 92.8 | 101.6 | +8.2 [6.8–9.7] | +3.8 | +3.5 |
| AVIF → texture resource | 92.9 | 103.3 | +10.3 [9.7–12.3] | +8.7 | +7.2 |
| PNG · `image.load_buffer` → texture resource | 93.0 | 104.4 | +11.4 [10.1–13.0] | +9.7 | +8.0 |
| JPEG · `image.load_buffer` → texture resource | 92.9 | 102.8 | +9.8 [6.0–12.5] | +7.9 | +8.0 |
| Extension enabled, no decode | 92.6 | 92.7 | +0.08 [0.05–0.08] | +0.08 | +0.03 |
| Stock engine, no decode | 92.9 | 93.0 | +0.09 [0.05–0.14] | +0.09 | +0.11 |

## Physical footprint

The same sampler read macOS's physical footprint, a separate kernel measure of physical memory charged to the process. RSS counts resident pages, which may include shared pages. Metal, allocator reuse, OS accounting and deferred work contribute to both measurements. The two-second observation measures memory the process continued to carry after explicit cleanup. It cannot attribute all residual bytes to a codec or establish a leak.

| Method | Baseline footprint | Peak increase [range] | Two seconds after release |
| --- | ---: | ---: | ---: |
| AVIF → GUI | 67.3 | +13.9 [13.6–15.8] | +5.1 |
| PNG → GUI | 67.7 | +15.1 [15.1–15.2] | +4.2 |
| JPEG → GUI | 67.4 | +11.6 [10.2–13.1] | +0.03 |
| AVIF → texture resource | 67.6 | +11.7 [11.0–13.7] | +4.5 |
| PNG → texture resource | 67.6 | +13.5 [12.7–14.8] | +3.6 |
| JPEG → texture resource | 67.5 | +13.2 [9.4–15.9] | +3.7 |
| Extension enabled, no decode | 67.3 | +0.06 [0.05–0.08] | −2.3 |
| Stock engine, no decode | 67.8 | +0.09 [0.05–0.14] | −2.4 |

## One game-object texture

Each decoder created one sprite texture in each of three fresh engine processes. The table gives median increases over the pre-decode baseline in MiB, with ranges for peak RSS.

| Method | Peak RSS [range] | RSS after release | Peak footprint | Footprint after release |
| --- | ---: | ---: | ---: | ---: |
| AVIF | +6.48 [6.11–6.55] | +4.88 | +7.80 | +1.66 |
| PNG · `image.load_buffer` | +4.98 [4.97–5.23] | +3.25 | +6.66 | +0.88 |
| JPEG · `image.load_buffer` | +6.69 [4.28–6.83] | +5.00 | +8.36 | +0.22 |

AVIF used 1.50 MiB more median peak RSS than PNG for a single texture. Over 20 replacements, peak RSS increases were **10.34 MiB for AVIF**, **11.41 MiB for PNG** and **9.84 MiB for JPEG**. The highest one-image JPEG run reached a similar peak increase to AVIF, with a wider spread. Run `--rounds 3 --iterations 1` once for each of `--case avif-native/resource`, `--case png-buffer/resource` and `--case jpeg-buffer/resource` to reproduce the three cohorts. [All nine single-texture measurements](mac_memory_single.json)

## Measurement

The [shared scene](compare/run.lua) loaded the compressed source into Lua before each baseline and retained it throughout the run. The PNG and AVIF represent the same alpha-bearing artwork and produce 1.69 MiB of RGBA8 per image. The opaque JPEG produces 1.27 MiB of RGB8.

After one second at baseline, each launch decoded the same image 20 times and created a real GUI texture or `resource.create_texture` resource. Before each replacement the scene deleted or released its previous texture and ran Lua garbage collection. After the last iteration it dropped the CPU result, ran garbage collection, and held the final texture for 0.3 seconds. It then released that texture, collected Lua again and idled for two seconds. The scene validates sample pixels before finishing. Both no-decode controls loaded the same compressed AVIF and advanced the phase sequence without decoding or creating textures. The stock control used an identically linked release engine with the AVIF extension omitted.

A separate Python process sampled `ri_resident_size` and `ri_phys_footprint` from Darwin's `proc_pid_rusage`. Requested polling interval was 5 ms. The median observed interval across launches was 7.7 ms and the median per-run p95 was 10.1 ms. The sampled peak is the highest observed value during the burst or final hold. Shorter spikes can fall between polls. The kernel's full-lifetime RSS high-water mark was 0–1.69 MiB above those sampled peaks. Baseline and final idle readings use medians of their last 250 ms, and the final hold uses its last 150 ms. Timing samples come from separate runs. [Per-launch memory results, sample counts and dispersion](mac_memory_results.json) · [Decode and texture timings](mac_compare.md)

## Reproduce

Build the macOS benchmark project with the commands in [the timing report](mac_compare.md), then run the memory sampler. Supply an equivalent no-extension release executable with `--stock-engine` to include the stock control. `--traces DIRECTORY` also saves the timestamped per-phase RSS and footprint observations in bytes.

```sh
python3 benchmark/mac_memory.py --engine "$app/Contents/MacOS/$exe" \
  --project "$app/Contents/Resources/game.projectc" \
  --rounds 3 --iterations 20 --interval-ms 5 --output /tmp/avif-mac-memory.json
```
