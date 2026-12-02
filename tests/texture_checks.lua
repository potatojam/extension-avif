local M = {}

function M.check_result(result, request, name)
    assert(not result.error, result.error)
    assert(result.id == request, "Mismatched request ID")
    assert(result.texture == name, "Mismatched destination")
    assert(result.width == 768 and result.height == 576, "Mismatched dimensions")
    assert(result.buffer == nil, "Texture API returned CPU pixels")
    assert(type(result.backend) == "string" and type(result.upload) == "string", "Missing backend/upload")
end

-- Report Lua callback failures even in release builds with logging disabled.
function M.checked(fn)
    return function(...)
        local ok, err = pcall(fn, ...)
        if not ok then msg.post("/tests#test", "failed", { reason = tostring(err) }) end
    end
end

function M.unexpected()
    msg.post("/tests#test", "failed", { reason = "Cancelled request ran its callback" })
end

return M
