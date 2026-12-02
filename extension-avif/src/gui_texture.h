#ifndef DEFOLD_AVIF_GUI_TEXTURE_H
#define DEFOLD_AVIF_GUI_TEXTURE_H

#include <dmsdk/dlib/image.h>
#include <dmsdk/gui/gui.h>

// Defold 1.14's gui.new_texture requires a Lua string. Its engine entry point
// accepts native pixels and preserves GUI ownership/deletion of the texture.
// This declaration is from engine/gui/src/gui.h (not yet in the public SDK).
// Keep this small compatibility boundary checked when upgrading Defold.
namespace dmGui {
    HTextureSource GetTexture(HScene scene, dmhash_t name);
    Result AddDynamicTexture(HScene scene, dmhash_t name, HTextureSource texture, NodeTextureType type,
                             uint32_t width, uint32_t height);
    Result DeleteDynamicTexture(HScene scene, dmhash_t name);
    Result SetDynamicTextureData(HScene scene, dmhash_t name, uint32_t width, uint32_t height,
                                 dmImage::Type type, dmImage::CompressionType compression_type,
                                 bool flip, const void* buffer, uint32_t buffer_size);
    Result NewDynamicTexture(HScene scene, dmhash_t path, uint32_t width, uint32_t height,
                             dmImage::Type type, dmImage::CompressionType compression_type,
                             bool flip, const void* buffer, uint32_t buffer_size);
}

#endif
