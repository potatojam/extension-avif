#ifndef AVIF_CONVERT_NATIVE_H
#define AVIF_CONVERT_NATIVE_H

#include <avif/avif.h>
#include <libyuv/convert_argb.h>

// Upstream libavif uses the same range/matrix pairs. libyuv's ARGB functions
// write BGRA bytes. Swapping the U/V planes and matrix writes RGBA directly.
static const libyuv::YuvConstants* AvifNativeMatrix(const avifImage* image) {
    const bool full = image->yuvRange == AVIF_RANGE_FULL;
    switch (image->matrixCoefficients) {
        case AVIF_MATRIX_COEFFICIENTS_BT709:
            return full ? &libyuv::kYvuF709Constants : &libyuv::kYvuH709Constants;
        case AVIF_MATRIX_COEFFICIENTS_BT470BG:
        case AVIF_MATRIX_COEFFICIENTS_BT601:
        case AVIF_MATRIX_COEFFICIENTS_UNSPECIFIED:
            return full ? &libyuv::kYvuJPEGConstants : &libyuv::kYvuI601Constants;
        case AVIF_MATRIX_COEFFICIENTS_BT2020_NCL:
            return full ? &libyuv::kYvuV2020Constants : &libyuv::kYvu2020Constants;
        default:
            return 0;
    }
}

// The caller passes the address of the first displayed scanline. A negative
// stride lets libyuv produce the engine's bottom-up layout during conversion.
static bool AvifConvertNative(const avifImage* image, uint8_t* output, int output_stride) {
    const bool subsampled = image->yuvFormat == AVIF_PIXEL_FORMAT_YUV420;
    if (!subsampled && image->yuvFormat != AVIF_PIXEL_FORMAT_YUV444) return false;
    if (subsampled && image->yuvChromaSamplePosition != AVIF_CHROMA_SAMPLE_POSITION_UNKNOWN) return false;
    const libyuv::YuvConstants* matrix = AvifNativeMatrix(image);
    if (!matrix) return false;

    const uint8_t* y = image->yuvPlanes[AVIF_CHAN_Y];
    const uint8_t* u = image->yuvPlanes[AVIF_CHAN_U];
    const uint8_t* v = image->yuvPlanes[AVIF_CHAN_V];
    const int stride_y = image->yuvRowBytes[AVIF_CHAN_Y];
    const int stride_u = image->yuvRowBytes[AVIF_CHAN_U];
    const int stride_v = image->yuvRowBytes[AVIF_CHAN_V];
    const int width = image->width;
    const int height = image->height;
    if (image->depth == 10 && subsampled && !image->alphaPlane) {
        // libyuv counts 16-bit input samples per stride. The RGBA stride is in bytes.
        return libyuv::I010ToARGBMatrixFilter(
            reinterpret_cast<const uint16_t*>(y), stride_y / 2,
            reinterpret_cast<const uint16_t*>(v), stride_v / 2,
            reinterpret_cast<const uint16_t*>(u), stride_u / 2,
            output, output_stride, matrix, width, height, libyuv::kFilterBilinear) == 0;
    }
    if (image->depth != 8) return false;
    if (image->alphaPlane) {
        const int multiply = !image->alphaPremultiplied;
        if (subsampled) {
            return libyuv::I420AlphaToARGBMatrixFilter(y, stride_y, v, stride_v, u, stride_u,
                image->alphaPlane, image->alphaRowBytes, output, output_stride, matrix, width, height,
                multiply, libyuv::kFilterBilinear) == 0;
        }
        return libyuv::I444AlphaToARGBMatrix(y, stride_y, v, stride_v, u, stride_u,
            image->alphaPlane, image->alphaRowBytes, output, output_stride, matrix, width, height, multiply) == 0;
    }
    if (subsampled) {
        return libyuv::I420ToARGBMatrixFilter(y, stride_y, v, stride_v, u, stride_u,
            output, output_stride, matrix, width, height, libyuv::kFilterBilinear) == 0;
    }
    return libyuv::I444ToARGBMatrix(y, stride_y, v, stride_v, u, stride_u,
        output, output_stride, matrix, width, height) == 0;
}

#endif
