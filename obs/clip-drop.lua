-- clip-drop: a saved replay stays on this PC, and after the game your clip page opens, where you pick what to upload.
-- With "Post every clip by itself" ticked, uploader/post.mjs posts each one right away, without a window.
obs = obslua
local ffi = require("ffi")

ffi.cdef [[
char *obs_frontend_get_last_replay(void);
void bfree(void *ptr);
int MultiByteToWideChar(unsigned int codepage, unsigned long flags, const char *str, int len, wchar_t *out, int outlen);
intptr_t ShellExecuteW(void *hwnd, const wchar_t *verb, const wchar_t *file, const wchar_t *args, const wchar_t *dir, int show);
int MessageBeep(unsigned int type);
]]
-- The obslua binding cannot free the returned path, so it is read and freed through ffi.
local frontend = ffi.load("obs-frontend-api")
local libobs = ffi.load("obs")
local shell32 = ffi.load("shell32")
local user32 = ffi.load("user32")

local fresh = 0 -- clips saved since the page was last opened from here
local open_after = true
local post_all = false -- nothing leaves this PC until the box is ticked
local privacy = "unlisted"
local title = ""
local kids = false

local function warn(text) obs.script_log(obs.LOG_WARNING, "clip-drop: " .. text) end

-- UTF-8 to UTF-16, so non-ASCII folder names survive.
local function wide(text)
    local size = ffi.C.MultiByteToWideChar(65001, 0, text, -1, nil, 0)
    local out = ffi.new("wchar_t[?]", size)
    ffi.C.MultiByteToWideChar(65001, 0, text, -1, out, size)
    return out
end

-- The page's address, from the same file the page itself uses.
local function site()
    local file = io.open(script_path() .. "../docs/config.js", "r")
    if not file then return nil end
    local text = file:read("*a")
    file:close()
    return text:match('siteUrl:%s*"(https://[%w%.%-_/]+)"')
end

-- Through Explorer, which runs as the normal user: OBS may run as administrator, and a browser started by it would too.
local function open_page()
    local address = site()
    if not address then return warn("no page address in docs/config.js, so the page was not opened") end
    local result = shell32.ShellExecuteW(nil, wide("open"), wide("explorer.exe"), wide('"' .. address .. '/?new"'), nil, 1)
    if result <= 32 then warn("could not open the page (error " .. tonumber(result) .. ")") end
end

-- Starts the uploader without a window. It has a queue of its own, and goes on when OBS closes.
local function start_uploader(args)
    local result = shell32.ShellExecuteW(nil, wide("open"), wide("node.exe"), wide(string.format('"%s../uploader/post.mjs" %s', script_path(), args)), nil, 0)
    if result > 32 then return true end
    warn("could not start Node.js (error " .. tonumber(result) .. ")")
    return false
end

-- A title in quotes: a quote or a backslash inside would end it early.
local function quoted(text) return '"' .. text:gsub('[%c"\\]', " ") .. '"' end

local function replay_saved()
    local pointer = frontend.obs_frontend_get_last_replay()
    if pointer == nil then
        warn("OBS gave no path for the saved replay")
        user32.MessageBeep(0x10) -- the Windows failure sound
        return
    end
    local clip = ffi.string(pointer)
    libobs.bfree(pointer)
    fresh = fresh + 1
    user32.MessageBeep(0x40) -- the Windows "Asterisk" sound: the clip is safe
    if not post_all then
        obs.script_log(obs.LOG_INFO, "clip-drop: saved on this PC, not uploaded: " .. clip)
        return
    end
    local args = '"' .. clip .. '" --privacy ' .. privacy .. (title ~= "" and " --title " .. quoted(title) or "") .. (kids and " --kids" or "")
    if start_uploader(args) then
        obs.script_log(obs.LOG_INFO, "clip-drop: saved, and on its way to YouTube: " .. clip)
    else
        user32.MessageBeep(0x10)
    end
end

local function game_over()
    if not post_all and open_after and fresh > 0 then open_page() end
    fresh = 0
end

function script_description()
    return [[Your replay key saves the clip on this PC, and a sound says so. Nothing is uploaded. After the game your page opens at My PC: tick the good ones there and press Upload.

Or tick the box below, and every clip is posted on your YouTube by itself. One sound: it's saved. Two sounds: the link is ready to paste. Another sound: something went wrong, and the log says what. With the box ticked you ask for every clip you save to be posted. You certify that each one complies with the YouTube Terms of Service (www.youtube.com/t/terms), including its Community Guidelines, and that you don't violate others' copyright or privacy rights.]]
end

function script_properties()
    local all = obs.obs_properties_create()
    obs.obs_properties_add_bool(all, "open_after", "Open my page when I stop the replay buffer or close OBS, if there are new clips")
    obs.obs_properties_add_bool(all, "post_all", "Post every clip by itself, right after it is saved")
    local who = obs.obs_properties_add_list(all, "privacy", "Who can watch on YouTube", obs.OBS_COMBO_TYPE_LIST, obs.OBS_COMBO_FORMAT_STRING)
    obs.obs_property_list_add_string(who, "Anyone with the link (unlisted)", "unlisted")
    obs.obs_property_list_add_string(who, "Everyone (public)", "public")
    obs.obs_property_list_add_string(who, "Only me (private)", "private")
    obs.obs_properties_add_text(all, "title", "Title, followed by the date and time", obs.OBS_TEXT_DEFAULT)
    obs.obs_properties_add_bool(all, "kids", "My clips are made for kids")
    obs.obs_properties_add_button(all, "open_now", "Open my clip page", function()
        open_page()
        return false
    end)
    obs.obs_properties_add_button(all, "open_log", "Open the log", function()
        shell32.ShellExecuteW(nil, wide("open"), wide("notepad.exe"), wide('"' .. os.getenv("APPDATA") .. '\\clip-drop\\log.txt"'), nil, 1)
        return false
    end)
    return all
end

function script_defaults(settings)
    obs.obs_data_set_default_bool(settings, "open_after", true)
    obs.obs_data_set_default_bool(settings, "post_all", false)
    obs.obs_data_set_default_string(settings, "privacy", "unlisted")
    obs.obs_data_set_default_string(settings, "title", "Clip")
end

function script_update(settings)
    open_after = obs.obs_data_get_bool(settings, "open_after")
    post_all = obs.obs_data_get_bool(settings, "post_all")
    kids = obs.obs_data_get_bool(settings, "kids")
    title = obs.obs_data_get_string(settings, "title")
    local who = obs.obs_data_get_string(settings, "privacy")
    privacy = (who == "public" or who == "private") and who or "unlisted"
end

function script_load(settings)
    if not pcall(function() return frontend.obs_frontend_get_last_replay end) then
        return warn("needs OBS 29 or newer. Replays are saved, but without the sound and the page")
    end
    obs.obs_frontend_add_event_callback(function(event)
        if event == obs.OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED then replay_saved() end
        if event == obs.OBS_FRONTEND_EVENT_REPLAY_BUFFER_STOPPED then game_over() end
    end)
    if obs.obs_data_get_bool(settings, "post_all") then start_uploader("--resume") end -- what was left when Windows was shut down or the connection was gone
end

-- Also when OBS closes, which may end the script before it hears that the buffer stopped.
function script_unload() game_over() end
