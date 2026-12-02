// Link this test against libavif built with AVIF_LIBYUV enabled for an
// independent reference. The shipping libavif archive omits that component.
#include "../extension-avif/src/convert_native.h"
#include <algorithm>
#include <stdio.h>
#include <string.h>
#include <vector>

static bool Matches(int width, int height, int depth, avifPixelFormat format, avifRange range,
                    avifMatrixCoefficients matrix, int alpha) {
    // An aligned crop exercises padded input strides and nonzero plane offsets.
    avifImage* image = avifImageCreate(width + 4, height, depth, format);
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
                if (depth == 8) plane[x] = random >> 24;
                else reinterpret_cast<uint16_t*>(plane)[x] = random >> (32 - depth);
            }
            plane += avifImagePlaneRowBytes(image, channel);
        }
    }

    avifImage view = {};
    avifCropRect crop = {2, 0, static_cast<uint32_t>(width), static_cast<uint32_t>(height)};
    ok = ok && avifImageSetViewRect(&view, image, &crop) == AVIF_RESULT_OK;
    avifRGBImage reference;
    avifRGBImageSetDefaults(&reference, &view);
    reference.depth = 8;
    reference.format = AVIF_RGB_FORMAT_RGBA;
    reference.alphaPremultiplied = AVIF_TRUE;
    ok = ok && avifRGBImageAllocatePixels(&reference) == AVIF_RESULT_OK;
    ok = ok && avifImageYUVToRGB(&view, &reference) == AVIF_RESULT_OK;
    const int stride = width * 4 + 8;
    std::vector<uint8_t> result(stride * height);
    for (int step : {stride, -stride}) {
        std::fill(result.begin(), result.end(), 0xab);
        uint8_t* row = result.data() + (step < 0 ? (height - 1) * stride : 0);
        ok = ok && AvifConvertNative(&view, row, step);
        for (int y = 0; ok && y < height; ++y) {
            uint8_t* actual = row + y * step;
            ok = memcmp(actual, reference.pixels + y * reference.rowBytes, width * 4) == 0;
            for (int x = width * 4; x < stride; ++x) ok = ok && actual[x] == 0xab;
        }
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
                            if (!Matches(width, height, 8, format, range, matrix, alpha)) {
                                fprintf(stderr, "Mismatch %dx%d format=%d range=%d matrix=%d alpha=%d\n",
                                        width, height, format, range, matrix, alpha);
                                return 1;
                            }
                            ++count;
                        }
                        if (format == AVIF_PIXEL_FORMAT_YUV420) {
                            if (!Matches(width, height, 10, format, range, matrix, 0)) {
                                fprintf(stderr, "10-bit mismatch %dx%d range=%d matrix=%d\n",
                                        width, height, range, matrix);
                                return 1;
                            }
                            ++count;
                        }
                    }
                }
            }
        }
    }
    struct Fallback {
        int depth;
        avifPixelFormat format;
        bool alpha, explicit_siting, unsupported_matrix;
    };
    const Fallback fallbacks[] = {
        {8, AVIF_PIXEL_FORMAT_YUV420, false, true, false},
        {8, AVIF_PIXEL_FORMAT_YUV420, false, false, true},
        {8, AVIF_PIXEL_FORMAT_YUV422, false, false, false},
        {10, AVIF_PIXEL_FORMAT_YUV420, true, false, false},
        {10, AVIF_PIXEL_FORMAT_YUV420, false, true, false},
        {10, AVIF_PIXEL_FORMAT_YUV420, false, false, true},
        {10, AVIF_PIXEL_FORMAT_YUV444, false, false, false},
        {10, AVIF_PIXEL_FORMAT_YUV422, false, false, false},
        {10, AVIF_PIXEL_FORMAT_YUV400, false, false, false},
        {12, AVIF_PIXEL_FORMAT_YUV420, false, false, false},
    };
    for (const Fallback& input : fallbacks) {
        avifImage* image = avifImageCreate(2, 2, input.depth, input.format);
        if (!image) return 1;
        if (avifImageAllocatePlanes(image, input.alpha ? AVIF_PLANES_ALL : AVIF_PLANES_YUV) != AVIF_RESULT_OK) {
            avifImageDestroy(image);
            return 1;
        }
        image->matrixCoefficients = input.unsupported_matrix
            ? AVIF_MATRIX_COEFFICIENTS_YCGCO : AVIF_MATRIX_COEFFICIENTS_BT601;
        image->yuvChromaSamplePosition = input.explicit_siting
            ? AVIF_CHROMA_SAMPLE_POSITION_COLOCATED : AVIF_CHROMA_SAMPLE_POSITION_UNKNOWN;
        uint8_t output[16] = {};
        bool converted = AvifConvertNative(image, output, 8);
        avifImageDestroy(image);
        if (converted) {
            fprintf(stderr, "Expected fallback at depth=%d format=%d\n", input.depth, input.format);
            return 1;
        }
    }
    printf("%d pixel cases with both output strides and %zu fallback cases passed.\n",
           count, sizeof(fallbacks) / sizeof(fallbacks[0]));
    return 0;
}
