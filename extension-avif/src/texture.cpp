#include "texture.h"
#include "gui_texture.h"
#include <dmsdk/gamesys/resources/res_texture.h>
#include <dmsdk/resource/resource.hpp>

#if defined(DM_PLATFORM_HTML5)
extern "C" int avif_web_upload_texture(uint32_t id, uint32_t gl_name);
#endif

namespace {
struct Destination {
    dmGui::HScene scene;
    HResourceDescriptor descriptor;
    dmGameSystem::TextureResource* resource;
};

// Look up the current owner every time. A graphics handle is only read from a
// live, type-checked resource; no resource or scene pointer survives an await.
const char* Resolve(lua_State* L, HResourceFactory factory, const AvifTarget& target, Destination* out) {
    dmhash_t path = target.name;
    if (target.kind == AVIF_GUI) {
        out->scene = dmGui::LuaCheckScene(L);
        dmGui::HTextureSource source = dmGui::GetTexture(out->scene, target.name);
        if (!source) return 0; // A new GUI texture is created only after decode succeeds.
        if (ResourceGetPath(factory, reinterpret_cast<void*>(static_cast<uintptr_t>(source)), &path) != RESOURCE_RESULT_OK)
            return "GUI texture resource is unavailable";
    }
    HResourceType texture_type = 0;
    if (ResourceGetDescriptorByHash(factory, path, &out->descriptor) != RESOURCE_RESULT_OK ||
        ResourceGetTypeFromExtension(factory, "texturec", &texture_type) != RESOURCE_RESULT_OK ||
        ResourceDescriptorGetType(out->descriptor) != texture_type)
        return "Expected an existing writable 2D texture resource";
    if (out->scene) {
        // 1.14 has no dynamic-texture query. With null data this entry point
        // returns DATA_ERROR for a dynamic entry and INVAL_ERROR for a static
        // entry, before invoking a resource callback or changing scene state.
        dmGui::Result probe = dmGui::SetDynamicTextureData(out->scene, target.name, 0, 0,
            dmImage::TYPE_RGBA, dmImage::COMPRESSION_TYPE_NONE, false, 0, 0);
        if (probe != dmGui::RESULT_DATA_ERROR) return "GUI target must be a dynamic texture";
    }
    out->resource = static_cast<dmGameSystem::TextureResource*>(ResourceDescriptorGetResource(out->descriptor));
    dmGraphics::HContext graphics = dmGraphics::GetInstalledContext();
    if (!out->resource || !out->resource->m_Texture ||
        dmGraphics::GetTextureType(graphics, out->resource->m_Texture) != dmGraphics::TEXTURE_TYPE_2D ||
        dmGraphics::GetTextureMipmapCount(graphics, out->resource->m_Texture) != 1)
        return "Expected a single-mipmap 2D texture";
    return 0;
}
}

const char* AvifCheckTarget(lua_State* L, int index, HResourceFactory factory, AvifTarget* target) {
    luaL_checktype(L, index, LUA_TTABLE);
    lua_getfield(L, index, "gui");
    lua_getfield(L, index, "resource");
    bool gui = !lua_isnil(L, -2);
    if (gui == !lua_isnil(L, -1)) {
        lua_pop(L, 2);
        return "Specify exactly one AVIF texture target, gui or resource";
    }
    target->kind = gui ? AVIF_GUI : AVIF_RESOURCE;
    target->name = dmScript::CheckHashOrString(L, gui ? -2 : -1);
    lua_pop(L, 2);
    Destination dst = {};
    const char* error = Resolve(L, factory, *target, &dst);
    target->scene_key = reinterpret_cast<uintptr_t>(dst.scene);
    if (!error && dst.resource) target->original = dst.resource->m_Texture;
    return error;
}

bool AvifSupportsDirectUpload() {
#if defined(DM_PLATFORM_HTML5)
    dmGraphics::AdapterFamily adapter = dmGraphics::GetInstalledAdapterFamily();
    return adapter == dmGraphics::ADAPTER_FAMILY_OPENGL || adapter == dmGraphics::ADAPTER_FAMILY_OPENGLES;
#else
    return false;
#endif
}

#if defined(DM_PLATFORM_HTML5)
static int UploadWebSource(dmGraphics::HTexture texture, uint32_t id) {
    void* native = 0;
    if (dmGraphics::GetTextureHandle(texture, &native) != dmGraphics::HANDLE_RESULT_OK || !native) return 0;
    return avif_web_upload_texture(id, *static_cast<const uint32_t*>(native));
}

static const char* CommitWebTexture(lua_State* L, HResourceFactory factory, const AvifTarget& target,
                                    uint32_t id, const dmGraphics::TextureParams& params, Destination* dst) {
    dmGraphics::HContext graphics = dmGraphics::GetInstalledContext();
    dmGraphics::HTexture old = dst->resource ? dst->resource->m_Texture : 0;
    if (old && dmGraphics::GetTextureWidth(graphics, old) == params.m_Width &&
               dmGraphics::GetTextureHeight(graphics, old) == params.m_Height) {
        // Reuse a compatible level without reallocating its GPU storage. The
        // WebGL bridge keeps the decoded source on a format mismatch (-1).
        int result = UploadWebSource(old, id);
        if (result > 0) return 0;
        if (result == 0) return "Unable to upload AVIF into WebGL texture";
    }

    // Keep an existing texture visible if allocation, context access or the
    // browser upload fails. Only incompatible sizes/formats need two GPU levels.
    dmGraphics::TextureCreationParams create;
    create.m_Width = create.m_OriginalWidth = params.m_Width;
    create.m_Height = create.m_OriginalHeight = params.m_Height;
    dmGraphics::HTexture fresh = dmGraphics::NewTexture(graphics, create);
    if (!fresh) return "Unable to allocate WebGL texture";
    dmGraphics::SetTexture(graphics, fresh, params); // GL allocates RGBA8 storage without CPU pixels.
    if (UploadWebSource(fresh, id) <= 0) {
        dmGraphics::DeleteTexture(graphics, fresh);
        return "Unable to upload AVIF into WebGL texture";
    }
    if (!old) {
        // Defold requires initial GUI pixels. One transparent pixel registers
        // the owner without allocating an image-sized dummy pixel buffer.
        const uint32_t clear = 0;
        if (dmGui::NewDynamicTexture(dst->scene, target.name, 1, 1, dmImage::TYPE_RGBA,
                dmImage::COMPRESSION_TYPE_NONE, false, &clear, sizeof(clear)) != dmGui::RESULT_OK) {
            dmGraphics::DeleteTexture(graphics, fresh);
            return "Unable to create dynamic GUI texture";
        }
        if (Resolve(L, factory, target, dst) || !dst->resource) {
            dmGraphics::DeleteTexture(graphics, fresh);
            dmGui::DeleteDynamicTexture(dst->scene, target.name);
            return "Unable to resolve new GUI texture";
        }
        old = dst->resource->m_Texture;
    }
    if (dst->scene) {
        // Re-register the same resource with its real GUI auto-size. The GUI
        // releases its old reference and owns this replacement one.
        dmResource::IncRef(factory, dst->resource);
        dmGui::AddDynamicTexture(dst->scene, target.name,
            static_cast<dmGui::HTextureSource>(reinterpret_cast<uintptr_t>(dst->resource)),
            dmGui::NODE_TEXTURE_TYPE_TEXTURE, params.m_Width, params.m_Height);
    }
    dst->resource->m_Texture = fresh;
    dmGraphics::DeleteTexture(graphics, old);
    return 0;
}
#endif

const char* AvifUploadTexture(lua_State* L, HResourceFactory factory, const AvifTarget& target,
                              uint32_t id, uint32_t width, uint32_t height, const uint8_t* pixels,
                              dmGraphics::HTexture* committed) {
    Destination dst = {};
    const char* error = Resolve(L, factory, target, &dst);
    if (error) return error;
    if ((dst.resource ? dst.resource->m_Texture : 0) != target.original)
        return "AVIF texture target was deleted or replaced";
    dmGraphics::HContext graphics = dmGraphics::GetInstalledContext();
    uint32_t limit = dmGraphics::GetMaxTextureSize(graphics);
    if (width > limit || height > limit) return "Image exceeds the graphics adapter's texture size limit";
    if (dst.resource && (dst.resource->m_Uploading ||
        dmGraphics::GetTextureStatusFlags(graphics, dst.resource->m_Texture) & dmGraphics::TEXTURE_STATUS_DATA_PENDING))
        return "Texture already has an upload in progress";
    uint32_t bytes = width * height * 4;
    if (dst.scene && pixels) {
        dmGui::Result result = dst.resource
            ? dmGui::SetDynamicTextureData(dst.scene, target.name, width, height, dmImage::TYPE_RGBA,
                dmImage::COMPRESSION_TYPE_NONE, false, pixels, bytes)
            : dmGui::NewDynamicTexture(dst.scene, target.name, width, height, dmImage::TYPE_RGBA,
                dmImage::COMPRESSION_TYPE_NONE, false, pixels, bytes);
        if (result != dmGui::RESULT_OK) return "Unable to upload dynamic GUI texture";
        dmGui::HTextureSource source = dmGui::GetTexture(dst.scene, target.name);
        *committed = reinterpret_cast<dmGameSystem::TextureResource*>(static_cast<uintptr_t>(source))->m_Texture;
        return 0;
    }
    dmGraphics::TextureParams params;
    params.m_Width = (uint16_t)width;
    params.m_Height = (uint16_t)height;
    params.m_Depth = 1;
    params.m_LayerCount = 1;
    params.m_MinFilter = dmGraphics::TEXTURE_FILTER_LINEAR;
    params.m_Format = dmGraphics::TEXTURE_FORMAT_RGBA;
    params.m_DataSize = bytes;
    params.m_Data = pixels;
#if defined(DM_PLATFORM_HTML5)
    if (!pixels) {
        error = CommitWebTexture(L, factory, target, id, params, &dst);
        if (error) return error;
    } else
#endif
    {
        dmGraphics::SetTexture(graphics, dst.resource->m_Texture, params);
    }
    dst.resource->m_OriginalWidth = (uint16_t)width;
    dst.resource->m_OriginalHeight = (uint16_t)height;
    *committed = dst.resource->m_Texture;
    ResourceDescriptorSetResourceSize(dst.descriptor, dmGraphics::GetTextureResourceSize(graphics, *committed));
    return 0;
}
