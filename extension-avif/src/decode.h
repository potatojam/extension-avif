#pragma once

#include <stddef.h>
#include <stdint.h>

const size_t AVIF_INPUT_LIMIT = 32 * 1024 * 1024;
const uint32_t AVIF_DIMENSION_LIMIT = 8192;
const uint32_t AVIF_PIXEL_LIMIT = 16 * 1024 * 1024;

inline bool AvifValidDimensions(uint32_t w, uint32_t h) {
    return w && h && w <= AVIF_DIMENSION_LIMIT && h <= AVIF_DIMENSION_LIMIT && w * h <= AVIF_PIXEL_LIMIT;
}

struct avifDecoder;
struct AvifPlan {
    avifDecoder* decoder;
    uint32_t width, height; // Display dimensions after crop and orientation.
    uint32_t crop_x, crop_y, crop_w, crop_h;
};

// The caller keeps the compressed bytes alive until AvifClose.
bool AvifOpen(const uint8_t* data, size_t size, AvifPlan* plan, char* error, size_t error_size);
bool AvifRead(const AvifPlan& plan, uint8_t* pixels, char* error, size_t error_size);
void AvifClose(AvifPlan* plan);

// The standalone Wasm module returns a malloc-owned image to its JS caller.
struct AvifImage { uint8_t* pixels; uint32_t width, height; };
extern "C" bool avif_decode_rgba(const uint8_t* data, size_t size, AvifImage* out, char* error, size_t error_size);
