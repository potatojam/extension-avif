-- Benchmark one decoder and its normal texture API per fresh engine launch.
local M = {}
local is_web = sys.get_sys_info().system_name == "HTML5"
local function now_ms()
    if is_web then return tonumber(html5.run("performance.now()")) end
    return socket.gettime() * 1000
end

local function setting(name, default)
    if is_web then
        local value = html5.run("new URLSearchParams(location.search).get('" .. name .. "') || ''")
        return value ~= "" and value or default
    end
    return sys.get_config_string("compare." .. name, default)
end

local function publish(self, result, failed)
    self.active = false
    local encoded = json.encode(result)
    if is_web then
        local name = failed and "avifCompareError" or "avifCompareResult"
        html5.run("window." .. name .. "=" .. encoded)
    else
        local file = assert(io.open(self.output, "wb"))
        assert(file:write(encoded))
        assert(file:close())
        msg.post("@system:", "exit", { code = failed and 1 or 0 })
    end
end

local files = {
    avif = "/example/assets/ridgeline.avif",
    texture = "/example/assets/ridgeline.avif",
    png = "/example/http/web/images/ridgeline.png",
    jpeg = "/benchmark/compare/ridgeline.jpg"
}
-- x/y (from the top), followed by approximate independent RGBA samples
-- from the source PNG and RGB samples from its opaque JPEG rendition.
local probes = {
    { 0,   0,   { 0, 0, 0, 0 },         { 13, 28, 35 } },
    { 195, 130, { 255, 226, 165, 255 }, { 255, 226, 166 } },
    { 100, 500, { 16, 57, 71, 255 },    { 15, 57, 71 } },
    { 400, 500, { 53, 141, 146, 255 },  { 53, 141, 145 } },
    { 63,  3,   { 25, 23, 19, 26 },     { 29, 42, 51 } }
}

local function check_pixels(self, decoded)
    assert(decoded.width == 768 and decoded.height == 576, "Unexpected dimensions")
    local channels = self.format == "jpeg" and 3 or 4
    local stream
    if type(decoded.buffer) ~= "string" then
        stream = buffer.get_stream(decoded.buffer, self.format == "avif" and "rgba" or "data")
    end
    local pixels = {}
    for _, probe in ipairs(probes) do
        local start = ((decoded.height - probe[2] - 1) * decoded.width + probe[1]) * channels
        local expected = probe[channels == 4 and 3 or 4]
        local values = {}
        for c = 1, channels do
            local value = stream and stream[start + c] or decoded.buffer:byte(start + c)
            assert(math.abs(expected[c] - value) <= 6, "Unexpected color/alpha/orientation at " .. probe[1] .. "," .. probe[2])
            values[c] = value
        end
        pixels[#pixels + 1] = values
    end
    self.result.width = decoded.width
    self.result.height = decoded.height
    self.result.channels = channels
    self.result.pixels = pixels
end

local function record(self, sample)
    local samples = self.result.samples
    samples[#samples + 1] = sample
    if #samples < self.iterations then
        self.pending = false
    elseif self.memory_phase then
        -- Allow the callback and its decoded CPU buffer to leave scope before GC.
        self.memory_phase = "finish_decode"
    else
        publish(self, self.result, false)
    end
end

local function gpu_complete_ms(self)
    if self.sync_gpu then
        return tonumber(html5.run("window.avifTextureProbe.sync(); performance.now()")) - self.started
    end
end

local function consume(self, decoded, ready)
    assert(decoded and not decoded.error, decoded and decoded.error or "Image decode failed")
    if self.format == "avif" then
        assert(decoded.backend == self.method, "Unexpected AVIF decoder")
    end
    local texture
    local upload_start = now_ms()
    if self.sink == "resource" then
        local header = {
            width = decoded.width, height = decoded.height,
            type = graphics.TEXTURE_TYPE_2D,
            format = self.format == "jpeg" and graphics.TEXTURE_FORMAT_RGB or graphics.TEXTURE_FORMAT_RGBA,
        }
        if self.texture then
            resource.set_texture(self.texture, header, decoded.buffer)
            texture = self.texture
        else
            texture = assert(resource.create_texture(self.name, header, decoded.buffer))
        end
    elseif self.format == "avif" then
        assert(avif.new_gui_texture(self.name, decoded))
    else
        -- GUI's true flip argument preserves the already bottom-up pixel layout.
        assert(gui.new_texture(self.name, decoded.width, decoded.height, decoded.type, decoded.buffer, true))
    end
    local finished = now_ms()
    local gpu_ms = gpu_complete_ms(self)
    local decode_ms = decoded.decode_ms or (ready - self.started)
    local sample = {
        decode_ms = decode_ms,
        ready_ms = ready - self.started,
        upload_ms = finished - upload_start,
        work_ms = (self.setup_ms or 0) + decode_ms + (finished - upload_start),
        total_ms = finished - self.started,
        gpu_complete_ms = gpu_ms,
    }
    -- Keep the texture through a frame. Release and collect it before the next timer.
    self.texture = texture or self.name
    if #self.result.samples + 1 == self.iterations then
        check_pixels(self, decoded)
    end
    record(self, sample)
end

local function on_avif(self, decoded)
    local ready = now_ms()
    local ok, err = pcall(consume, self, decoded, ready)
    if not ok then publish(self, tostring(err), true) end
end

local function on_texture(self, decoded)
    local finished = now_ms()
    local ok, err = pcall(function()
        assert(decoded and not decoded.error, decoded and decoded.error or "Texture decode failed")
        local gpu_ms = gpu_complete_ms(self)
        assert(decoded.width == 768 and decoded.height == 576, "Unexpected texture dimensions")
        assert(decoded.backend == self.method and not decoded.buffer, "Unexpected texture decode result")
        assert(decoded.texture == hash(self.name), "Unexpected destination texture")
        self.texture = decoded.texture
        self.result.width, self.result.height = decoded.width, decoded.height
        self.result.channels, self.result.upload = 4, decoded.upload
        record(self, {
            decode_ms = decoded.decode_ms,
            upload_ms = decoded.upload_ms,
            work_ms = (self.setup_ms or 0) + decoded.decode_ms + decoded.upload_ms,
            total_ms = finished - self.started,
            gpu_complete_ms = gpu_ms,
        })
    end)
    if not ok then publish(self, tostring(err), true) end
end

local function release_texture(self)
    if self.texture then
        if self.sink == "resource" then resource.release(self.texture)
        else gui.delete_texture(self.texture) end
        self.texture = nil
    end
end

local function submit(self)
    if not self.reuse then release_texture(self) end
    collectgarbage("collect")
    self.pending = true
    local i = #self.result.samples + 1
    if not self.reuse then
        self.name = self.sink == "gui" and ("comparison_" .. i) or ("/comparison_" .. i .. ".texturec")
    end
    self.started = now_ms()
    if self.texture_compare and self.sink == "resource" and not self.reuse then
        self.texture = assert(resource.create_texture(self.name, {
            width = 1, height = 1,
            type = graphics.TEXTURE_TYPE_2D, format = graphics.TEXTURE_FORMAT_RGBA,
        }))
        self.setup_ms = now_ms() - self.started
    end
    if self.format == "avif" then
        assert(avif.decode(self.bytes, on_avif, self.method))
    elseif self.format == "texture" then
        local target = self.sink == "gui" and {gui = self.name} or {resource = self.texture}
        assert(avif.load_texture(self.bytes, target, on_texture, self.method))
    else
        local decoded = self.load(self.bytes, self.options)
        consume(self, decoded, now_ms())
    end
end

local function configure(self)
    local codec = setting("codec", is_web and "avif-browser" or "avif-native")
    self.format, self.method = codec:match("^(%a+)%-(%a+)$")
    assert(files[self.format], "Unknown codec: " .. codec)
    self.texture_compare = self.format == "texture" or setting("texture_compare", "") == "1"
    self.sync_gpu = is_web and setting("sync_gpu", "") == "1"
    self.iterations = assert(tonumber(setting("iterations", "11")))
    assert(self.iterations > 0 and self.iterations == math.floor(self.iterations))
    if self.format ~= "avif" and self.format ~= "texture" then
        assert((self.method == "load" and self.sink == "gui") or
            (self.method == "buffer" and self.sink == "resource"), "Invalid image API / texture API combination")
        self.load = self.method == "load" and image.load or image.load_buffer
    end
    self.options = { premultiply_alpha = true, flip_vertically = true }
    self.bytes = assert(sys.load_resource(files[self.format]))
    self.result = {codec = codec, sink = self.sink, encoded_bytes = #self.bytes, samples = {}}
    self.reuse = setting("reuse", "") == "1"
    if self.reuse then
        assert(self.sink == "resource" and (self.format == "avif" or self.format == "texture"))
        self.name = "/comparison_reused.texturec"
        self.texture = assert(resource.create_texture(self.name, {
            width = 768, height = 576,
            type = graphics.TEXTURE_TYPE_2D, format = graphics.TEXTURE_FORMAT_RGBA,
        }))
        self.result.reuse = true
    end
    local memory = setting("memory", "")
    if memory == "1" or memory == "true" then
        local control = setting("control", "")
        self.result.control = control == "1" or control == "true"
        self.memory_phase = "startup"
        self.memory_frames = 0
    end
end

local function mark(self, phase)
    self.memory_phase = phase
    self.phase_start = now_ms()
    if is_web then
        html5.run("window.avifMemoryPhase='" .. phase .. "'; window.avifMemoryNext=false")
    else
        -- Replace atomically so an external sampler never sees a partial marker.
        local path = self.output .. ".phase"
        local file = assert(io.open(path .. ".tmp", "wb"))
        assert(file:write(phase))
        assert(file:close())
        assert(os.rename(path .. ".tmp", path))
    end
end

local function advance(self, delay_ms)
    if is_web then return html5.run("window.avifMemoryNext ? '1' : '0'") == "1" end
    return now_ms() - self.phase_start >= delay_ms
end

local function memory_tick(self)
    local phase = self.memory_phase
    if phase == "startup" then
        self.memory_frames = self.memory_frames + 1
        if self.memory_frames >= 5 then
            collectgarbage("collect")
            mark(self, "baseline")
        end
    elseif phase == "baseline" then
        if advance(self, 1000) then
            self.memory_frames = 0
            mark(self, "decoding")
        end
    elseif phase == "decoding" then
        if self.result.control then
            self.memory_frames = self.memory_frames + 1
            if self.memory_frames == self.iterations then self.memory_phase = "finish_decode" end
        elseif not self.pending then
            submit(self)
        end
    elseif phase == "finish_decode" then
        collectgarbage("collect")
        mark(self, "loaded")
    elseif phase == "loaded" then
        if advance(self, 300) then
            release_texture(self)
            collectgarbage("collect")
            mark(self, "released")
        end
    elseif phase == "released" and advance(self, 2000) then
        publish(self, self.result, false)
    end
end

function M.init(self, sink)
    self.sink = setting("sink", "gui")
    if self.sink ~= sink then return end
    self.output = not is_web and setting("output", "avif-compare.json") or nil
    self.active = true
    local ok, err = pcall(configure, self)
    if not ok then publish(self, tostring(err), true) end
end

function M.update(self)
    if self.active and (self.memory_phase or not self.pending) then
        local ok, err = pcall(self.memory_phase and memory_tick or submit, self)
        if not ok then publish(self, tostring(err), true) end
    end
end

return M
