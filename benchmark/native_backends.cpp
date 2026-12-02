// Compare statically linked AV1 backends through the extension's native RGBA path.
#include "decode.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <sys/resource.h>
#include <vector>

#ifdef AVIF_BENCH_MASK_DAV1D_ASM
extern "C" void dav1d_set_cpu_flags_mask(unsigned mask);
#endif

static double PeakRssMiB() {
    struct rusage usage;
    if (getrusage(RUSAGE_SELF, &usage)) std::exit(1);
#ifdef __APPLE__
    return usage.ru_maxrss / (1024.0 * 1024);
#else
    return usage.ru_maxrss / 1024.0;
#endif
}

int main(int argc, char** argv) {
    if (argc < 3 || argc > 4) {
        std::fprintf(stderr, "Usage: %s image.avif odd_warm_repeats [dump.rgba]\n", argv[0]);
        return 1;
    }
    int repeats = std::atoi(argv[2]);
    if (repeats < 1 || repeats > 1001 || repeats % 2 == 0) return 1;
    FILE* input = std::fopen(argv[1], "rb");
    if (!input || std::fseek(input, 0, SEEK_END)) return 1;
    long length = std::ftell(input);
    if (length <= 0 || static_cast<size_t>(length) > AVIF_INPUT_LIMIT) return 1;
    std::rewind(input);
    std::vector<uint8_t> bytes(length);
    if (std::fread(bytes.data(), 1, bytes.size(), input) != bytes.size()) return 1;
    std::fclose(input);

#ifdef AVIF_BENCH_MASK_DAV1D_ASM
    dav1d_set_cpu_flags_mask(0);
#endif
    std::vector<double> warm(repeats);
    double before = PeakRssMiB();
    double cold = 0;
    uint32_t width = 0, height = 0;
    double peak = before;
    for (int i = 0; i <= repeats; ++i) {
        AvifImage image = {};
        char error[256] = {};
        auto start = std::chrono::steady_clock::now();
        if (!avif_decode_rgba(bytes.data(), bytes.size(), &image, error, sizeof(error))) {
            std::fprintf(stderr, "%s\n", error);
            return 1;
        }
        double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
        if (i == 0) cold = ms;
        else warm[i - 1] = ms;
        if (i == repeats) {
            width = image.width;
            height = image.height;
            peak = PeakRssMiB();
            if (argc == 4) {
                FILE* output = std::fopen(argv[3], "wb");
                size_t size = static_cast<size_t>(width) * height * 4;
                if (!output || std::fwrite(image.pixels, 1, size, output) != size || std::fclose(output)) return 1;
            }
        }
        std::free(image.pixels);
    }
    std::sort(warm.begin(), warm.end());
    std::printf("%ux%u cold_ms=%.4f warm_ms=%.4f before_peak_mib=%.3f peak_mib=%.3f\n",
                width, height, cold, warm[repeats / 2], before, peak);
    return 0;
}
