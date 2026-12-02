---@meta
---@diagnostic disable: lowercase-global, missing-return

---@alias avif.decoder "native"|"browser"|"sidecar"
---@alias avif.backend "auto"|avif.decoder

---Completed requests always have an ID. The image fields are present on success.
---@class avif.result
---@field id integer Request ID.
---@field error? string Reason the decode or texture upload failed.
---@field width? integer Display width in pixels.
---@field height? integer Display height in pixels.
---@field backend? avif.decoder Decoder that produced the image.
---@field decode_ms? number Milliseconds from dispatch until the decoded image was ready.

---@class avif.decode_result : avif.result
---@field buffer? buffer_data Lua-owned Defold buffer with four premultiplied RGBA bytes per pixel in the `rgba` stream. Rows start at the bottom of the image.

---@class avif.texture_result : avif.result
---@field texture? hash GUI texture name or texture resource path as a hash.
---@field upload? "bitmap"|"sidecar"|"pixels" Identifies a browser image, downloadable WASM memory or Defold pixels as the upload source.
---@field upload_ms? number Milliseconds spent preparing the destination and submitting the upload.

---@class avif.gui_target
---@field gui string|hash Dynamic texture name in the calling GUI scene. Creates or updates the texture.
---@field resource? nil

---@class avif.resource_target
---@field resource string|hash Path or path hash of an existing writable, single-mipmap 2D RGBA texture.
---@field gui? nil

---@alias avif.texture_target avif.gui_target|avif.resource_target

-- Defold supplies the global and its functions at runtime.
if false then
    ---@class defold_api.avif
    avif = {}

    ---Queues a still AVIF for asynchronous decoding into a pixel buffer.
    ---@param bytes string Encoded AVIF from a custom resource or HTTP response, up to 32 MiB.
    ---@param callback fun(self: script_instance, result: avif.decode_result) Called in the submitting script instance.
    ---@param backend? avif.backend Defaults to "auto". HTML5 tries the browser and falls back to downloadable WASM. Native platforms use "native".
    ---@return integer|nil id Request ID for avif.cancel(), or nil if rejected.
    ---@return string|nil reason Reason for an immediate rejection.
    function avif.decode(bytes, callback, backend) end

    ---Queues a still AVIF for decoding and uploads it to the given GUI texture or texture resource.
    ---@param bytes string Encoded AVIF from a custom resource or HTTP response, up to 32 MiB.
    ---@param target avif.texture_target Supply exactly one destination, gui or resource.
    ---@param callback fun(self: script_instance, result: avif.texture_result) Called in the submitting script instance after upload or on failure.
    ---@param backend? avif.backend Defaults to "auto". HTML5 tries the browser and falls back to downloadable WASM. Native platforms use "native".
    ---@return integer|nil id Request ID for avif.cancel(), or nil if rejected.
    ---@return string|nil reason Reason for an immediate rejection.
    function avif.load_texture(bytes, target, callback, backend) end

    ---Cancels a pending decode or texture load and suppresses its callback.
    ---@param id integer Request ID returned by avif.decode() or avif.load_texture().
    ---@return boolean cancelled True if the request was pending.
    function avif.cancel(id) end

    ---Creates a dynamic texture in the calling GUI scene. Release it with gui.delete_texture() when finished.
    ---@param id string|hash Name for the new dynamic texture.
    ---@param result avif.decode_result Successful pixel result from avif.decode().
    ---@return boolean success True if the texture was created.
    ---@return integer|nil gui_result_code Numeric Defold GUI result code on failure.
    function avif.new_gui_texture(id, result) end
end
