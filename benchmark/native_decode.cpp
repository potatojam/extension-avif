// Compare two static decoder builds using identical input, allocation and output settings.
#include <avif/avif.h>
#ifdef AVIF_BENCH_NATIVE_CONVERSION
#include "../extension-avif/src/convert_native.h"
#endif
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <time.h>

static double now_ms(void)
{
    struct timespec value;
    clock_gettime(CLOCK_MONOTONIC, &value);
    return value.tv_sec * 1000.0 + value.tv_nsec / 1000000.0;
}

static int compare_doubles(const void *a, const void *b)
{
    double x = *(const double *)a;
    double y = *(const double *)b;
    return (x > y) - (x < y);
}

static void check(avifResult result)
{
    if (result != AVIF_RESULT_OK) {
        fprintf(stderr, "%s\n", avifResultToString(result));
        exit(1);
    }
}

int main(int argc, char **argv)
{
    if (argc != 3 && argc != 4) {
        fprintf(stderr, "Usage: %s image.avif repeats [output.rgba]\n", argv[0]);
        return 2;
    }
    int repeats = atoi(argv[2]);
    if (repeats < 1 || repeats > 999 || repeats % 2 == 0) return 2;
    FILE *f = fopen(argv[1], "rb");
    if (!f || fseek(f, 0, SEEK_END) != 0) return 1;
    long length = ftell(f);
    if (length <= 0) return 1;
    rewind(f);
    uint8_t *input = static_cast<uint8_t*>(malloc((size_t)length));
    if (!input || fread(input, 1, (size_t)length, f) != (size_t)length) return 1;
    fclose(f);

    double totals[999], conversions[999];
    double cold = 0;
    uint32_t width = 0, height = 0;
    for (int i = -1; i < repeats; ++i) {
        double start = now_ms();
        avifDecoder *dec = avifDecoderCreate();
        if (!dec) return 1;
        dec->maxThreads = 1;
        dec->codecChoice = AVIF_CODEC_CHOICE_DAV1D;
        dec->ignoreExif = AVIF_TRUE;
        dec->ignoreXMP = AVIF_TRUE;
        check(avifDecoderSetIOMemory(dec, input, (size_t)length));
        check(avifDecoderParse(dec));
        check(avifDecoderNextImage(dec));
        avifRGBImage rgb;
        avifRGBImageSetDefaults(&rgb, dec->image);
        rgb.depth = 8;
        rgb.format = AVIF_RGB_FORMAT_RGBA;
        rgb.alphaPremultiplied = AVIF_TRUE;
        rgb.maxThreads = 1;
        check(avifRGBImageAllocatePixels(&rgb));
        double before_rgb = now_ms();
#ifdef AVIF_BENCH_NATIVE_CONVERSION
        if (!AvifConvertNative(dec->image, rgb.pixels, rgb.rowBytes))
#endif
            check(avifImageYUVToRGB(dec->image, &rgb));
        double after_rgb = now_ms();
        width = rgb.width;
        height = rgb.height;
        avifDecoderDestroy(dec);
        double finished = now_ms();
        if (i < 0) cold = finished - start;
        else {
            totals[i] = finished - start;
            conversions[i] = after_rgb - before_rgb;
        }
        if (argc == 4 && i == repeats - 1) {
            size_t bytes = (size_t)rgb.rowBytes * height;
            FILE *out = fopen(argv[3], "wb");
            if (!out || fwrite(rgb.pixels, 1, bytes, out) != bytes || fclose(out)) return 1;
        }
        avifRGBImageFreePixels(&rgb);
    }
    free(input);
    qsort(totals, (size_t)repeats, sizeof(double), compare_doubles);
    qsort(conversions, (size_t)repeats, sizeof(double), compare_doubles);
    struct rusage usage;
    if (getrusage(RUSAGE_SELF, &usage)) return 1;
    double peak_mib = (double)usage.ru_maxrss / 1024;
#if defined(__APPLE__)
    peak_mib /= 1024;
#endif
    printf("%ux%u cold=%.3f ms median=%.3f ms conversion_median=%.3f ms peak_rss=%.2f MiB\n",
           width, height, cold, totals[repeats / 2], conversions[repeats / 2], peak_mib);
    return 0;
}
