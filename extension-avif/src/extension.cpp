#include <dmsdk/sdk.h>
#include <dmsdk/dlib/time.h>
#include "decode.h"
#include "gui_texture.h"
#include "texture.h"
#include <dmsdk/resource/resource.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(DM_PLATFORM_HTML5)
#include <emscripten/emscripten.h>
#include <dmsdk/dlib/configfile.h>
extern "C" void avif_web_decode(uint32_t id, uint32_t size, int mode, int direct_texture);
extern "C" void avif_web_discard_texture(uint32_t id);
#else
#include <dmsdk/dlib/jobsystem.h>
#endif

namespace {
enum Backend { AUTO, BROWSER, SIDECAR, NATIVE };
const char* const BACKEND_NAMES[] = {"auto", "browser", "sidecar", "native", 0};
enum State { QUEUED, RUNNING, DONE };

struct Request {
    Request* next;
    dmScript::LuaCallbackInfo* callback;
    int input_ref;
    const uint8_t* input;
    size_t input_size;
    uint32_t id, width, height;
    AvifTarget target;
    Backend backend;
    State state;
    bool cancelled;
    bool direct;
    dmBuffer::HBuffer buffer;
    uint8_t* pixels;
    uint64_t started, finished;
    char error[192];
#if !defined(DM_PLATFORM_HTML5)
    AvifPlan plan;
    HJob worker;
#endif
};

// Requests outside the bounded decode window retain only compressed input.
// Only the queue head can upload a texture or invoke a Lua callback.
HResourceFactory factory = 0;
Request* head = 0;
Request* tail = 0;
size_t input_bytes = 0;
uint32_t count = 0;
uint32_t next_id = 0; // Keep increasing across engine reboots (late JS callbacks).
#if defined(DM_PLATFORM_HTML5)
int web_texture_concurrency = 1;

Request* FindRunning(uint32_t id) {
    for (Request* r = head; r; r = r->next) {
        if (r->id == id && r->state == RUNNING) return r;
    }
    return 0;
}
#else
HJobContext jobs = 0;
#endif

uint32_t BigEndian32(const uint8_t* p) {
    return uint32_t(p[0]) << 24 | uint32_t(p[1]) << 16 | uint32_t(p[2]) << 8 | p[3];
}

bool IsAvif(const uint8_t* data, size_t size) {
    if (size < 16 || memcmp(data + 4, "ftyp", 4)) return false;
    uint64_t box_size = BigEndian32(data);
    size_t header_size = 8;
    if (box_size == 1) {
        if (size < 24) return false;
        box_size = (uint64_t(BigEndian32(data + 8)) << 32) | BigEndian32(data + 12);
        header_size = 16;
    } else if (box_size == 0) box_size = size;
    if (box_size < header_size + 8 || box_size > size) return false;
    for (size_t i = header_size; i + 4 <= box_size; i += 4) {
        if (i == header_size + 4) continue; // minor version, not a compatible brand
        if (!memcmp(data + i, "avif", 4) || !memcmp(data + i, "avis", 4)) return true;
    }
    return false;
}

bool AllocatePixels(Request* r, uint32_t width, uint32_t height) {
    if (r->buffer || r->pixels || !AvifValidDimensions(width, height)) return false;
    r->width = width;
    r->height = height;
    if (r->target.kind != AVIF_PIXELS) {
        r->pixels = static_cast<uint8_t*>(malloc(width * height * 4));
        return r->pixels != 0;
    }
    const dmBuffer::StreamDeclaration stream = {dmHashString64("rgba"), dmBuffer::VALUE_TYPE_UINT8, 4};
    if (dmBuffer::Create(width * height, &stream, 1, &r->buffer) != dmBuffer::RESULT_OK) return false;
    uint32_t size;
    void* bytes;
    if (dmBuffer::GetBytes(r->buffer, &bytes, &size) != dmBuffer::RESULT_OK || size != width * height * 4) return false;
    r->pixels = static_cast<uint8_t*>(bytes);
    return true;
}

#if !defined(DM_PLATFORM_HTML5)
int32_t ReadWorker(HJobContext, HJob, void*, void* data) {
    Request* r = static_cast<Request*>(data);
    AvifRead(r->plan, r->pixels, r->error, sizeof(r->error));
    AvifClose(&r->plan);
    r->finished = dmTime::GetMonotonicTime();
    return 0;
}
#endif

void Dispatch(Request* r) {
    r->state = RUNNING;
    r->started = dmTime::GetMonotonicTime();
#if defined(DM_PLATFORM_HTML5)
    r->direct = r->target.kind != AVIF_PIXELS && AvifSupportsDirectUpload();
    avif_web_decode(r->id, (uint32_t)r->input_size, r->backend, r->direct);
#else
    r->backend = NATIVE;
    if (AvifOpen(r->input, r->input_size, &r->plan, r->error, sizeof(r->error))) {
        if (!AllocatePixels(r, r->plan.width, r->plan.height)) {
            snprintf(r->error, sizeof(r->error), "Unable to allocate Defold pixel buffer");
        } else {
            Job job = {ReadWorker, 0, 0, r};
            r->worker = JobSystemCreateJob(jobs, &job);
            if (r->worker && JobSystemPushJob(jobs, r->worker) == JOBSYSTEM_RESULT_OK) return;
            if (r->worker) JobSystemCancelJob(jobs, r->worker);
            r->worker = 0;
            snprintf(r->error, sizeof(r->error), "Unable to schedule AVIF decode");
        }
        AvifClose(&r->plan);
    }
    r->state = DONE;
#endif
}

int Rejected(lua_State* L, const char* message) {
    lua_pushnil(L);
    lua_pushstring(L, message);
    return 2;
}

int Enqueue(lua_State* L, bool texture) {
    size_t size;
    const uint8_t* data = reinterpret_cast<const uint8_t*>(luaL_checklstring(L, 1, &size));
    int callback_index = texture ? 3 : 2;
    luaL_checktype(L, callback_index, LUA_TFUNCTION);
    Backend backend = static_cast<Backend>(luaL_checkoption(L, callback_index + 1, "auto", BACKEND_NAMES));
#if defined(DM_PLATFORM_HTML5)
    if (backend == NATIVE) return Rejected(L, "Native decoder requires a native target");
#else
    if (backend != AUTO && backend != NATIVE) return Rejected(L, "Selected AVIF backend requires HTML5");
    if (!jobs) return Rejected(L, "Defold job system unavailable");
#endif
    if (size > AVIF_INPUT_LIMIT) return Rejected(L, "AVIF input exceeds 32 MiB");
    if (!IsAvif(data, size)) return Rejected(L, "Expected AVIF file signature");
    if (count >= 32 || input_bytes + size > 64 * 1024 * 1024) return Rejected(L, "AVIF decode queue is full");
    AvifTarget target = {};
    if (texture) {
        const char* error = AvifCheckTarget(L, 2, factory, &target);
        if (error) return Rejected(L, error);
    }
    Request* r = static_cast<Request*>(calloc(1, sizeof(Request)));
    if (!r) return Rejected(L, "Unable to allocate AVIF request");
    r->target = target;
    r->callback = dmScript::CreateCallback(L, callback_index);
    if (!r->callback) { free(r); return Rejected(L, "Unable to retain AVIF callback"); }
    r->input = data;
    r->input_size = size;
    lua_pushvalue(L, 1);
    r->input_ref = luaL_ref(L, LUA_REGISTRYINDEX);
    r->backend = backend;
    r->id = ++next_id;
    if (r->id == 0) r->id = ++next_id;
    if (tail) tail->next = r;
    else head = r;
    tail = r;
    input_bytes += size;
    ++count;
    lua_pushnumber(L, r->id);
    return 1;
}

int Decode(lua_State* L) { return Enqueue(L, false); }
int LoadTexture(lua_State* L) { return Enqueue(L, true); }

void Destroy(Request* r) {
    lua_State* L = dmScript::GetCallbackLuaContext(r->callback);
    luaL_unref(L, LUA_REGISTRYINDEX, r->input_ref);
    dmScript::DestroyCallback(r->callback);
    if (r->target.kind != AVIF_PIXELS) free(r->pixels);
    if (r->buffer) dmBuffer::Destroy(r->buffer);
#if defined(DM_PLATFORM_HTML5)
    if (r->direct) avif_web_discard_texture(r->id);
#else
    AvifClose(&r->plan);
#endif
    free(r);
}

void Unlink(Request* r, Request* previous) {
    if (previous) previous->next = r->next;
    else head = r->next;
    if (tail == r) tail = previous;
    --count;
    input_bytes -= r->input_size;
}

int Cancel(lua_State* L) {
    lua_Number id = luaL_checknumber(L, 1);
    Request* previous = 0;
    for (Request* r = head; r; previous = r, r = r->next) {
        if (r->id != id || r->cancelled) continue;
        r->cancelled = true;
#if !defined(DM_PLATFORM_HTML5)
        // A running native worker owns the pixels until it returns.
        if (r->state != RUNNING || !r->worker)
#endif
        {
            Unlink(r, previous);
            Destroy(r);
        }
        lua_pushboolean(L, true);
        return 1;
    }
    lua_pushboolean(L, false);
    return 1;
}

void AdvanceTextureTarget(const AvifTarget& target, dmGraphics::HTexture committed) {
    if (target.original == committed) return;
    for (Request* pending = head; pending; pending = pending->next) {
        AvifTarget& next = pending->target;
        if (next.kind == AVIF_PIXELS || next.original != target.original) continue;
        // A nonzero graphics handle is globally unique. A missing GUI entry
        // is identified by its name inside the submitting scene.
        if (target.original || (next.scene_key == target.scene_key && next.name == target.name))
            next.original = committed;
    }
}

void Complete(Request* r) {
    if (r->cancelled || !dmScript::IsCallbackValid(r->callback) || !dmScript::SetupCallback(r->callback)) return;
    lua_State* L = dmScript::GetCallbackLuaContext(r->callback);
    bool texture = r->target.kind != AVIF_PIXELS;
    double upload_ms = 0;
    bool decoded = r->direct || r->pixels;
    if (texture && !r->error[0] && decoded) {
        uint64_t before = dmTime::GetMonotonicTime();
        dmGraphics::HTexture committed = 0;
        const char* error = AvifUploadTexture(L, factory, r->target, r->id, r->width, r->height, r->pixels, &committed);
        free(r->pixels); // The callback can now allocate or start another image without retaining this one.
        r->pixels = 0;
        upload_ms = (dmTime::GetMonotonicTime() - before) / 1000.0;
        if (error) snprintf(r->error, sizeof(r->error), "%s", error);
        else AdvanceTextureTarget(r->target, committed);
    }
    lua_createtable(L, 0, texture ? 8 : 6);
    lua_pushnumber(L, r->id); lua_setfield(L, -2, "id");
    if (r->error[0] || !decoded) {
        lua_pushstring(L, r->error[0] ? r->error : "AVIF decode failed"); lua_setfield(L, -2, "error");
    } else {
        lua_pushnumber(L, r->width); lua_setfield(L, -2, "width");
        lua_pushnumber(L, r->height); lua_setfield(L, -2, "height");
        lua_pushstring(L, BACKEND_NAMES[r->backend]); lua_setfield(L, -2, "backend");
        lua_pushnumber(L, (r->finished - r->started) / 1000.0); lua_setfield(L, -2, "decode_ms");
        if (texture) {
            dmScript::PushHash(L, r->target.name); lua_setfield(L, -2, "texture");
            lua_pushnumber(L, upload_ms); lua_setfield(L, -2, "upload_ms");
            const char* upload = !r->direct ? "pixels" : (r->backend == BROWSER ? "bitmap" : "sidecar");
            lua_pushstring(L, upload); lua_setfield(L, -2, "upload");
        } else {
            dmScript::PushBuffer(L, dmScript::LuaHBuffer(r->buffer, dmScript::OWNER_LUA));
            lua_setfield(L, -2, "buffer");
            r->buffer = 0; // Lua owns the exact buffer allocated for the decode.
        }
    }
    dmScript::PCall(L, 2, 0);
    dmScript::TeardownCallback(r->callback);
}

int NewGuiTexture(lua_State* L) {
    dmGui::HScene scene = dmGui::LuaCheckScene(L);
    dmhash_t id = dmScript::CheckHashOrString(L, 1);
    luaL_checktype(L, 2, LUA_TTABLE);
    lua_getfield(L, 2, "width");
    uint32_t width = luaL_checkinteger(L, -1);
    lua_getfield(L, 2, "height");
    uint32_t height = luaL_checkinteger(L, -1);
    lua_getfield(L, 2, "buffer");
    dmBuffer::HBuffer buffer = dmScript::CheckBufferUnpack(L, -1);
    void* bytes;
    uint32_t size;
    if (!AvifValidDimensions(width, height) || dmBuffer::GetBytes(buffer, &bytes, &size) != dmBuffer::RESULT_OK ||
        size != width * height * 4) return luaL_error(L, "Expected a packed RGBA8 AVIF decode result");
    dmGui::Result result = dmGui::NewDynamicTexture(scene, id, width, height, dmImage::TYPE_RGBA,
        dmImage::COMPRESSION_TYPE_NONE, false, bytes, size);
    lua_pushboolean(L, result == dmGui::RESULT_OK);
    if (result != dmGui::RESULT_OK) { lua_pushinteger(L, result); return 2; }
    return 1;
}

dmExtension::Result Initialize(dmExtension::Params* params) {
    factory = static_cast<HResourceFactory>(ExtensionParamsGetContextByName(params, RESOURCE_FACTORY_CONTEXT_NAME));
#if defined(DM_PLATFORM_HTML5)
    int limit = ConfigFileGetInt(params->m_ConfigFile, "avif.web_texture_concurrency", 1);
    web_texture_concurrency = limit < 1 ? 1 : (limit > 4 ? 4 : limit);
#else
    jobs = static_cast<HJobContext>(ExtensionParamsGetContextByName(params, JOB_SYSTEM_CONTEXT_NAME));
#endif
    const luaL_reg methods[] = {{"decode", Decode}, {"load_texture", LoadTexture}, {"cancel", Cancel}, {"new_gui_texture", NewGuiTexture}, {0, 0}};
    luaL_register(params->m_L, "avif", methods);
    lua_pop(params->m_L, 1);
    return dmExtension::RESULT_OK;
}

void StartQueued(Request* r) {
    if (r->state != QUEUED) return;
    if (!dmScript::IsCallbackValid(r->callback)) r->state = DONE;
    else Dispatch(r);
}

dmExtension::Result Update(dmExtension::Params*) {
    Request* r = head;
    if (!r) return dmExtension::RESULT_OK;
    StartQueued(r);
#if defined(DM_PLATFORM_HTML5)
    // Count completed images awaiting upload against the same limit. Stop
    // at a pixel request or an explicit software decode to preserve ordering.
    if (r->direct && r->backend != SIDECAR) {
        Request* pending = r->next;
        for (int i = 1; pending && i < web_texture_concurrency; ++i, pending = pending->next) {
            if (pending->target.kind == AVIF_PIXELS || pending->backend == SIDECAR) break;
            StartQueued(pending);
        }
    }
#else
    // Jobs without a completion callback are retired immediately by the worker.
    if (r->state == RUNNING && !JobSystemGetData(jobs, r->worker)) r->state = DONE;
#endif
    if (r->state == DONE) {
        Unlink(r, 0); // Callback is free to enqueue or cancel other requests.
        Complete(r);
        Destroy(r);
    }
    return dmExtension::RESULT_OK;
}

dmExtension::Result Finalize(dmExtension::Params*) {
#if !defined(DM_PLATFORM_HTML5)
    if (head && head->worker) {
        while (JobSystemCancelJob(jobs, head->worker) == JOBSYSTEM_RESULT_PENDING) dmTime::Sleep(1000);
    }
    jobs = 0;
#endif
    while (head) {
        Request* r = head;
        Unlink(r, 0);
        Destroy(r);
    }
    return dmExtension::RESULT_OK;
}
}

#if defined(DM_PLATFORM_HTML5)
extern "C" {
EMSCRIPTEN_KEEPALIVE const uint8_t* avif_web_input(uint32_t id) {
    Request* r = FindRunning(id);
    return r ? r->input : 0;
}
// The fallback runs synchronously on the main thread. If the browser rejects
// several images together, retry each in software only when it reaches the head.
EMSCRIPTEN_KEEPALIVE int avif_web_defer_fallback(uint32_t id) {
    Request* r = FindRunning(id);
    if (!r) return 1;
    if (r == head) return 0;
    r->backend = SIDECAR;
    r->state = QUEUED;
    return 1;
}
EMSCRIPTEN_KEEPALIVE uint8_t* avif_web_allocate(uint32_t id, uint32_t width, uint32_t height) {
    Request* r = FindRunning(id);
    return r && AllocatePixels(r, width, height) ? r->pixels : 0;
}
EMSCRIPTEN_KEEPALIVE void avif_web_error(uint32_t id, const char* error) {
    Request* r = FindRunning(id);
    if (!r) return;
    snprintf(r->error, sizeof(r->error), "%s", error ? error : "Web AVIF decoder unavailable");
    r->state = DONE;
}
EMSCRIPTEN_KEEPALIVE void avif_web_texture_ready(uint32_t id, int backend, uint32_t width, uint32_t height) {
    Request* r = FindRunning(id);
    if (!r) return;
    if (!r->direct || !AvifValidDimensions(width, height) || (backend != BROWSER && backend != SIDECAR)) {
        avif_web_error(id, "Invalid AVIF texture source");
        return;
    }
    r->width = width;
    r->height = height;
    r->backend = static_cast<Backend>(backend);
    r->finished = dmTime::GetMonotonicTime();
    r->state = DONE;
}
EMSCRIPTEN_KEEPALIVE void avif_web_finish(uint32_t id, int backend) {
    Request* r = FindRunning(id);
    if (!r) return;
    if (!r->pixels || (backend != BROWSER && backend != SIDECAR)) {
        avif_web_error(id, 0);
        return;
    }
    r->direct = false;
    r->backend = static_cast<Backend>(backend);
    r->finished = dmTime::GetMonotonicTime();
    r->state = DONE;
}
}
#endif

DM_DECLARE_EXTENSION(Avif, "Avif", 0, 0, Initialize, Update, 0, Finalize)
