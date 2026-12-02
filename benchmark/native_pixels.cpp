// Link this test against libavif built with AVIF_LIBYUV enabled for an
// independent reference. The shipping libavif archive omits that component.
#include "../extension-avif/src/convert_native.h"
#include <stdio.h>
#include <string.h>
#include <vector>

static bool Matches(int width, int height, avifPixelFormat format, avifRange range,
                    avifMatrixCoefficients matrix, int alpha) {
    avifImage* image = avifImageCreate(width, height, 8, format);
    if (!image) return false;
    image->matrixCoefficients = matrix;
    image->yuvRange = range;
    image->alphaPremultiplied = alpha == 2;
    bool ok = avifImageAllocatePlanes(image, alpha ? AVIF_PLANES_ALL : AVIF_PLANES_YUV) == AVIF_RESULT_OK;
    unsigned random = 73;
    for (int p = 0; ok && p < (alpha ? 4 : 3); ++p) {
        avifChannelIndex channel = static_cast<avifChannelIndex>(p);
        uint8_t* plane = avifImagePlane(image, channel);
        for (uint32_t y = 0; y < avifImagePlaneHeight(image, channel); ++y) {
            for (uint32_t x = 0; x < avifImagePlaneWidth(image, channel); ++x) {
                random = 1664525u * random + 1013904223u;
                plane[x] = random >> 24;
            }
            plane += avifImagePlaneRowBytes(image, channel);
        }
    }

    avifRGBImage reference;
    avifRGBImageSetDefaults(&reference, image);
    reference.depth = 8;
    reference.format = AVIF_RGB_FORMAT_RGBA;
    reference.alphaPremultiplied = AVIF_TRUE;
    ok = ok && avifRGBImageAllocatePixels(&reference) == AVIF_RESULT_OK;
    ok = ok && avifImageYUVToRGB(image, &reference) == AVIF_RESULT_OK;
    const int stride = width * 4 + 8;
    // Verify a negative stride, guard bytes, and arbitrary SIMD tail widths.
    std::vector<uint8_t> result(stride * height, 0xab);
    ok = ok && AvifConvertNative(image, result.data() + (height - 1) * stride, -stride);
    for (int y = 0; ok && y < height; ++y) {
        uint8_t* row = result.data() + (height - 1 - y) * stride;
        ok = memcmp(row, reference.pixels + y * reference.rowBytes, width * 4) == 0;
        for (int x = width * 4; x < stride; ++x) ok = ok && row[x] == 0xab;
    }
    avifRGBImageFreePixels(&reference);
    avifImageDestroy(image);
    return ok;
}

int main() {
    int count = 0;
    for (int width : {1, 2, 7, 17, 64, 65}) {
        for (int height : {1, 4, 9}) {
            for (avifPixelFormat format : {AVIF_PIXEL_FORMAT_YUV444, AVIF_PIXEL_FORMAT_YUV420}) {
                for (avifRange range : {AVIF_RANGE_FULL, AVIF_RANGE_LIMITED}) {
                    for (avifMatrixCoefficients matrix : {AVIF_MATRIX_COEFFICIENTS_BT601,
                         AVIF_MATRIX_COEFFICIENTS_BT709, AVIF_MATRIX_COEFFICIENTS_BT2020_NCL,
                         AVIF_MATRIX_COEFFICIENTS_BT470BG, AVIF_MATRIX_COEFFICIENTS_UNSPECIFIED}) {
                        for (int alpha = 0; alpha < 3; ++alpha) {
                            if (!Matches(width, height, format, range, matrix, alpha)) {
                                fprintf(stderr, "Mismatch %dx%d format=%d range=%d matrix=%d alpha=%d\n",
                                        width, height, format, range, matrix, alpha);
                                return 1;
                            }
                            ++count;
                        }
                    }
                }
            }
        }
    }
    // Each of these inputs belongs to the portable libavif path.
    avifImage* other = avifImageCreate(2, 2, 8, AVIF_PIXEL_FORMAT_YUV420);
    if (!other || avifImageAllocatePlanes(other, AVIF_PLANES_YUV) != AVIF_RESULT_OK) return 1;
    uint8_t output[16] = {};
    other->matrixCoefficients = AVIF_MATRIX_COEFFICIENTS_BT601;
    other->yuvChromaSamplePosition = AVIF_CHROMA_SAMPLE_POSITION_COLOCATED;
    bool rejected = !AvifConvertNative(other, output, 8);
    other->yuvChromaSamplePosition = AVIF_CHROMA_SAMPLE_POSITION_UNKNOWN;
    other->depth = 10;
    rejected = rejected && !AvifConvertNative(other, output, 8);
    other->depth = 8;
    other->matrixCoefficients = AVIF_MATRIX_COEFFICIENTS_YCGCO;
    rejected = rejected && !AvifConvertNative(other, output, 8);
    other->matrixCoefficients = AVIF_MATRIX_COEFFICIENTS_BT601;
    other->yuvFormat = AVIF_PIXEL_FORMAT_YUV422;
    rejected = rejected && !AvifConvertNative(other, output, 8);
    other->yuvFormat = AVIF_PIXEL_FORMAT_YUV420;
    avifImageDestroy(other);
    if (!rejected) return 1;
    printf("%d pixel/stride comparisons and four fallback cases passed.\n", count);
    return 0;
}
