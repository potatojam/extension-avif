// Decode the same in-memory AVIF with Apple's frameworks and the shipped codec.
// Build and run commands are in apple_imageio.md.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>

#include "../extension-avif/src/decode.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <mach/mach.h>
#include <unistd.h>

static bool read_imageio(const uint8_t* input, size_t length, AvifImage* out)
{
    CFDataRef data = CFDataCreateWithBytesNoCopy(nullptr, input, length, kCFAllocatorNull);
    CGImageSourceRef source = data ? CGImageSourceCreateWithData(data, nullptr) : nullptr;
    if (data) CFRelease(data);
    CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, nullptr) : nullptr;
    if (source) CFRelease(source);
    if (!image) return false;

    const size_t width = CGImageGetWidth(image);
    const size_t height = CGImageGetHeight(image);
    if (width > AVIF_DIMENSION_LIMIT || height > AVIF_DIMENSION_LIMIT ||
        !AvifValidDimensions((uint32_t)width, (uint32_t)height)) {
        CGImageRelease(image);
        return false;
    }
    out->pixels = static_cast<uint8_t*>(malloc(width * height * 4));
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef context = out->pixels && space ? CGBitmapContextCreate(
        out->pixels, width, height, 8, width * 4, space,
        static_cast<CGBitmapInfo>(kCGImageAlphaPremultipliedLast) | kCGBitmapByteOrder32Big) : nullptr;
    if (space) CGColorSpaceRelease(space);
    bool written = false;
    if (context) {
        // An unavailable host decoder can fail a draw silently. An invalid
        // premultiplied pixel makes an untouched destination detectable.
        out->pixels[0] = 255;
        out->pixels[3] = 0;
        // Replace all destination pixels, including fully transparent ones.
        CGContextSetBlendMode(context, kCGBlendModeCopy);
        CGContextTranslateCTM(context, 0, height);
        CGContextScaleCTM(context, 1, -1);
        CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
        CGContextRelease(context);
        written = out->pixels[0] <= out->pixels[3];
        out->width = (uint32_t)width;
        out->height = (uint32_t)height;
    }
    CGImageRelease(image);
    return written;
}

static mach_task_basic_info memory_info()
{
    mach_task_basic_info info = {};
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO, (task_info_t)&info, &count) != KERN_SUCCESS) {
        fprintf(stderr, "Unable to read task RSS\n");
        exit(1);
    }
    return info;
}

static int measure_rss(const uint8_t* input, size_t length, const char* mode)
{
    const bool baseline = strcmp(mode, "rss-baseline") == 0;
    const bool imageio = strcmp(mode, "rss-imageio") == 0;
    mach_task_basic_info start = memory_info(), live = {}, released = {};
    uint32_t width = 0, height = 0;
    uint64_t hash = 0;
    for (int i = 0; i < 32; ++i) {
        AvifImage image = {};
        @autoreleasepool {
            if (!baseline) {
                char error[192] = {};
                bool ok = imageio ? read_imageio(input, length, &image)
                                  : avif_decode_rgba(input, length, &image, error, sizeof(error));
                if (!ok) {
                    free(image.pixels);
                    fprintf(stderr, "%s\n", imageio ? "ImageIO decode failed" : error);
                    return 1;
                }
            }
        }
        if (i == 0) {
            width = image.width;
            height = image.height;
            hash = UINT64_C(14695981039346656037);
            for (size_t j = 0; j < (size_t)width * height * 4; ++j) {
                hash = (hash ^ image.pixels[j]) * UINT64_C(1099511628211);
            }
            live = memory_info();
        }
        free(image.pixels);
        if (i == 0) {
            usleep(250000);
            released = memory_info();
        }
    }
    usleep(250000);
    mach_task_basic_info final = memory_info();
    printf("%s %ux%u %016llx baseline=%llu live=%llu first_peak=%llu first_idle=%llu "
           "peak_32=%llu idle_32=%llu\n", mode, width, height, (unsigned long long)hash,
           start.resident_size, live.resident_size, live.resident_size_max, released.resident_size,
           final.resident_size_max, final.resident_size);
    return 0;
}

int main(int argc, char** argv)
{
    @autoreleasepool {
        if (argc != 3 || (strcmp(argv[2], "extension-first") && strcmp(argv[2], "imageio-first") &&
                          strcmp(argv[2], "rss-baseline") && strcmp(argv[2], "rss-extension") &&
                          strcmp(argv[2], "rss-imageio"))) {
            fprintf(stderr, "usage: %s file.avif {extension-first|imageio-first|rss-baseline|rss-extension|rss-imageio}\n", argv[0]);
            return 2;
        }
        // Both decoders borrow these bytes until each draw or decode finishes.
        __attribute__((objc_precise_lifetime)) NSData* input =
            [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:argv[1]]];
        if (!input || input.length > AVIF_INPUT_LIMIT) return 1;
        const uint8_t* bytes = static_cast<const uint8_t*>(input.bytes);
        const size_t length = input.length;
        if (strncmp(argv[2], "rss-", 4) == 0) return measure_rss(bytes, length, argv[2]);
        const int first = strcmp(argv[2], "extension-first") == 0 ? 0 : 1;
        const int repeats = 31;
        std::vector<double> warm[2];
        double cold[2] = {};
        AvifImage last[2] = {};
        for (int i = 0; i <= repeats; ++i) {
            for (int j = 0; j < 2; ++j) {
                @autoreleasepool {
                    const int backend = (first + i + j) % 2;
                    AvifImage out = {};
                    char error[192] = {};
                    const auto start = std::chrono::steady_clock::now();
                    const bool ok = backend == 0
                        ? avif_decode_rgba(bytes, length, &out, error, sizeof(error))
                        : read_imageio(bytes, length, &out);
                    const double ms = std::chrono::duration<double, std::milli>(
                        std::chrono::steady_clock::now() - start).count();
                    if (!ok) {
                        free(out.pixels);
                        fprintf(stderr, "%s\n", backend ? "ImageIO could not decode the image" : error);
                        return 1;
                    }
                    if (i) warm[backend].push_back(ms);
                    else cold[backend] = ms;
                    if (i == repeats) last[backend] = out;
                    else free(out.pixels);
                }
            }
        }
        for (int k = 0; k < 2; ++k) {
            std::sort(warm[k].begin(), warm[k].end());
            printf("%s first_ms=%.3f warm_median_ms=%.3f\n", k ? "ImageIO" : "extension",
                   cold[k], warm[k][repeats / 2]);
        }
        if (last[0].width != last[1].width || last[0].height != last[1].height) return 1;
        const size_t n = static_cast<size_t>(last[0].width) * last[0].height;
        int maximum[2] = {};
        double sum[2] = {};
        for (size_t i = 0; i < n * 4; ++i) {
            int channel = (i % 4 == 3);
            int delta = std::abs(int(last[0].pixels[i]) - int(last[1].pixels[i]));
            maximum[channel] = std::max(maximum[channel], delta);
            sum[channel] += delta;
        }
        printf("%ux%u RGB max=%d mean=%.4f alpha max=%d mean=%.4f\n",
               last[0].width, last[0].height, maximum[0], sum[0] / (3 * n),
               maximum[1], sum[1] / n);
        free(last[0].pixels);
        free(last[1].pixels);
        // This reference tolerance is for the included SDR artwork.
        return maximum[1] <= 1 && sum[0] / (3 * n) < 3.0 ? 0 : 1;
    }
}
