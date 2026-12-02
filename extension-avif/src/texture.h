#pragma once

#include <dmsdk/sdk.h>
#include <dmsdk/graphics/graphics.h>

enum AvifTargetKind { AVIF_PIXELS, AVIF_GUI, AVIF_RESOURCE };
struct AvifTarget {
    AvifTargetKind kind;
    dmhash_t name;
    dmGraphics::HTexture original;
    uintptr_t scene_key; // Identity only; never dereferenced after submission.
};

// Both operations run on the engine thread with the originating script instance active.
const char* AvifCheckTarget(lua_State* L, int index, HResourceFactory factory, AvifTarget* target);
const char* AvifUploadTexture(lua_State* L, HResourceFactory factory, const AvifTarget& target,
                              uint32_t id, uint32_t width, uint32_t height, const uint8_t* pixels,
                              dmGraphics::HTexture* committed);
bool AvifSupportsDirectUpload();
