#include "decode.h"
#if !defined(DM_PLATFORM_HTML5)

#include <avif/avif.h>
#include <stdlib.h>
#include <string.h>
#if !defined(__wasm__) && !defined(__EMSCRIPTEN__)
#include "convert_native.h"
#endif

// All public errors consist of a literal prefix and an optional libavif result.
static void SetError(char* out, size_t capacity, const char* message, const char* detail = "") {
    if (!capacity) return;
    while (capacity > 1 && *message) {
        *out++ = *message++;
        --capacity;
    }
    while (capacity > 1 && *detail) {
        *out++ = *detail++;
        --capacity;
    }
    *out = '\0';
}

void AvifClose(AvifPlan* plan) {
    if (plan->decoder) avifDecoderDestroy(plan->decoder);
    plan->decoder = 0;
}

bool AvifOpen(const uint8_t* data, size_t size, AvifPlan* plan, char* error, size_t error_size) {
    *plan = AvifPlan();
    if (!data || !size || size > AVIF_INPUT_LIMIT) {
        SetError(error, error_size, "AVIF input must be between 1 byte and 32 MiB");
        return false;
    }
    avifDecoder* d = avifDecoderCreate();
    if (!d) {
        SetError(error, error_size, "Unable to allocate AVIF decoder");
        return false;
    }
    d->codecChoice = AVIF_CODEC_CHOICE_DAV1D;
    d->maxThreads = 1;
    d->imageDimensionLimit = AVIF_DIMENSION_LIMIT;
    d->imageSizeLimit = AVIF_PIXEL_LIMIT;
    d->imageCountLimit = 1;
    d->ignoreExif = d->ignoreXMP = AVIF_TRUE;
    avifResult r = avifDecoderSetIOMemory(d, data, size);
    if (r == AVIF_RESULT_OK) r = avifDecoderParse(d);
    if (r != AVIF_RESULT_OK) {
        SetError(error, error_size, "AVIF parse failed: ", avifResultToString(r));
        avifDecoderDestroy(d);
        return false;
    }
    const avifImage* image = d->image;
    avifCropRect crop = {0, 0, image->width, image->height};
    if (!AvifValidDimensions(image->width, image->height) || d->imageCount != 1 ||
        ((image->transformFlags & AVIF_TRANSFORM_CLAP) &&
         !avifCropRectFromCleanApertureBox(&crop, &image->clap, image->width, image->height, &d->diag))) {
        SetError(error, error_size, "Expected a still AVIF with valid display dimensions");
        avifDecoderDestroy(d);
        return false;
    }
    bool turns = (image->transformFlags & AVIF_TRANSFORM_IROT) && (image->irot.angle & 1);
    plan->decoder = d;
    plan->width = turns ? crop.height : crop.width;
    plan->height = turns ? crop.width : crop.height;
    plan->crop_x = crop.x; plan->crop_y = crop.y;
    plan->crop_w = crop.width; plan->crop_h = crop.height;
    return true;
}

static void FlipRows(uint8_t* pixels, size_t stride, uint32_t height) {
    // Constant scratch space even for an 8192-pixel row.
    uint8_t scratch[1024];
    for (uint32_t y = 0; y < height / 2; ++y) {
        uint8_t* top = pixels + y * stride;
        uint8_t* bottom = pixels + (height - y - 1) * stride;
        for (size_t x = 0; x < stride; x += sizeof(scratch)) {
            size_t n = stride - x < sizeof(scratch) ? stride - x : sizeof(scratch);
            memcpy(scratch, top + x, n);
            memcpy(top + x, bottom + x, n);
            memcpy(bottom + x, scratch, n);
        }
    }
}

static void CopyTransformed(const AvifPlan& plan, const avifRGBImage& rgb, uint8_t* dest) {
    const avifImage* image = plan.decoder->image;
    const uint8_t angle = (image->transformFlags & AVIF_TRANSFORM_IROT) ? image->irot.angle : 0;
    for (uint32_t y = 0; y < plan.crop_h; ++y) {
        const uint8_t* row = rgb.pixels + (plan.crop_y + y) * rgb.rowBytes + plan.crop_x * 4;
        for (uint32_t x = 0; x < plan.crop_w; ++x) {
            uint32_t dx = x, dy = y;
            switch (angle) {
                case 1: dx = y; dy = plan.crop_w - 1 - x; break;
                case 2: dx = plan.crop_w - 1 - x; dy = plan.crop_h - 1 - y; break;
                case 3: dx = plan.crop_h - 1 - y; dy = x; break;
            }
            if (image->transformFlags & AVIF_TRANSFORM_IMIR) {
                if (image->imir.axis == 0) dy = plan.height - 1 - dy;
                else dx = plan.width - 1 - dx;
            }
            memcpy(dest + ((plan.height - 1 - dy) * plan.width + dx) * 4, row + x * 4, 4);
        }
    }
}

bool AvifRead(const AvifPlan& plan, uint8_t* pixels, char* error, size_t error_size) {
    avifResult r = avifDecoderNextImage(plan.decoder);
    if (r != AVIF_RESULT_OK) {
        SetError(error, error_size, "AV1 decode failed: ", avifResultToString(r));
        return false;
    }
    const avifImage* image = plan.decoder->image;
    AvifPlan display = plan;
    bool crop = image->width != plan.crop_w || image->height != plan.crop_h;
    // Aligned crops can borrow the coded YUV and alpha planes instead of
    // converting a second, uncropped RGBA image. Odd chroma offsets require
    // upsampling before cropping, per the clean-aperture specification.
    avifImage view = {};
    avifCropRect rect = {plan.crop_x, plan.crop_y, plan.crop_w, plan.crop_h};
    if (crop && !avifCropRectRequiresUpsampling(&rect, image->yuvFormat) &&
        avifImageSetViewRect(&view, image, &rect) == AVIF_RESULT_OK) {
        image = &view;
        display.crop_x = display.crop_y = 0;
        crop = false;
    }
    const uint8_t angle = (image->transformFlags & AVIF_TRANSFORM_IROT) ? image->irot.angle : 0;
    const bool scratch_needed = crop || (angle & 1);
    const bool mirrored = (image->transformFlags & AVIF_TRANSFORM_IMIR) != 0;
    bool flip_rows = (angle == 0) != (mirrored && image->imir.axis == 0);
    const bool flip_columns = (angle == 2) != (mirrored && image->imir.axis == 1);
    avifRGBImage rgb;
    avifRGBImageSetDefaults(&rgb, image);
    rgb.depth = 8;
    rgb.format = AVIF_RGB_FORMAT_RGBA;
    rgb.alphaPremultiplied = AVIF_TRUE;
    rgb.maxThreads = 1;
    rgb.rowBytes = image->width * 4;
    rgb.pixels = scratch_needed ? static_cast<uint8_t*>(malloc(rgb.rowBytes * image->height)) : pixels;
#if !defined(__wasm__) && !defined(__EMSCRIPTEN__)
    // Native conversion accepts signed strides, including the final GUI/GO
    // row order. Apply horizontal mirroring in place after conversion.
    int stride = (int)rgb.rowBytes;
    if (!scratch_needed && AvifConvertNative(image, pixels + (flip_rows ? (image->height - 1) * stride : 0),
                                              flip_rows ? -stride : stride)) {
        flip_rows = false;
    } else
#endif
    {
        r = rgb.pixels ? avifImageYUVToRGB(image, &rgb) : AVIF_RESULT_OUT_OF_MEMORY;
    }
    if (r != AVIF_RESULT_OK) {
        SetError(error, error_size, "AVIF color conversion failed: ", avifResultToString(r));
    } else if (scratch_needed) {
        CopyTransformed(display, rgb, pixels);
    } else {
        if (flip_rows) FlipRows(pixels, rgb.rowBytes, rgb.height);
        if (flip_columns) {
            for (uint32_t y = 0; y < rgb.height; ++y) {
                uint8_t* row = pixels + y * rgb.rowBytes;
                for (uint32_t x = 0; x < rgb.width / 2; ++x) {
                    uint8_t* a = row + x * 4;
                    uint8_t* b = row + (rgb.width - 1 - x) * 4;
                    uint8_t tmp[4];
                    memcpy(tmp, a, 4); memcpy(a, b, 4); memcpy(b, tmp, 4);
                }
            }
        }
    }
    if (scratch_needed) free(rgb.pixels);
    return r == AVIF_RESULT_OK;
}

extern "C" bool avif_decode_rgba(const uint8_t* data, size_t size, AvifImage* out, char* error, size_t error_size) {
    *out = AvifImage();
    AvifPlan plan;
    if (!AvifOpen(data, size, &plan, error, error_size)) return false;
    uint8_t* pixels = static_cast<uint8_t*>(malloc(plan.width * plan.height * 4));
    bool ok = pixels && AvifRead(plan, pixels, error, error_size);
    if (!pixels) SetError(error, error_size, "Unable to allocate AVIF pixels");
    if (ok) {
        out->pixels = pixels;
        out->width = plan.width;
        out->height = plan.height;
    } else free(pixels);
    AvifClose(&plan);
    return ok;
}
#endif
