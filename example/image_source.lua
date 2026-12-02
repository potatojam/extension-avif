local M = {}

local function image_url(filename)
    local base = sys.get_config_string("example.http_base_url")
    if not base or base == "" then
        if sys.get_sys_info().system_name == "HTML5" then
            base = html5.run("new URL('.', document.baseURI).href")
        else
            base = "http://127.0.0.1:8000/"
        end
    end
    return base:gsub("/+$", "") .. "/images/" .. filename
end

function M.cancel(self)
    -- Defold can still deliver an earlier GET after the user picks a new source.
    self.load_version = (self.load_version or 0) + 1
    if self.avif_request then
        avif.cancel(self.avif_request)
        self.avif_request = nil
    end
end

function M.status(result, png_api)
    if not result.backend then return png_api end
    local api = result.buffer and "avif.decode" or "avif.load_texture"
    return api .. " / " .. result.backend
end

function M.load(self, source, decode_png, load_texture, complete)
    M.cancel(self)
    local version = self.load_version

    local function on_avif(instance, result)
        if instance.load_version == version then
            instance.avif_request = nil
            complete(instance, result, result.error)
        end
    end
    local function track(id, reason)
        self.avif_request = id
        if not id then complete(self, nil, reason) end
    end

    if source == "local" then
        local bytes, reason = sys.load_resource("/example/assets/ridgeline.avif")
        if bytes then track(avif.decode(bytes, on_avif)) else complete(self, nil, reason) end
        return
    end

    local filename = source == "png" and "ridgeline.png" or "ridgeline.avif"
    http.request(image_url(filename), "GET", function(instance, _, response)
        if instance.load_version ~= version then return end
        local status = response.status
        if status == 0 then
            complete(instance, nil, "Server unavailable")
        elseif (status < 200 or status >= 300) and status ~= 304 then
            complete(instance, nil, "HTTP " .. status)
        elseif not response.response or #response.response == 0 then
            complete(instance, nil, "Empty image response")
        elseif source == "png" then
            local result = decode_png(response.response)
            if result then complete(instance, result) else complete(instance, nil, "Invalid PNG") end
        else
            track(load_texture(instance, response.response, on_avif))
        end
    end, nil, nil, { timeout = 10 })
end

return M
