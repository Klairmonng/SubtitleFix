--[[
SubFix for VLC  -  View > SubFix (or: Tools/"VLC" menu > Extensions > SubFix on macOS)

Finds subtitles in your language for the video that is playing, fixes their timing
to the movie's audio, and loads them into VLC. The work is done by the SubFix app
(installed separately); this extension only starts it and loads the result.

Installed automatically by the SubFix installer. Do not edit the two lines below by
hand - re-run the installer (or "Install VLC extension" in SubFix settings) instead.
]]

local WIN_LAUNCH = [[@@WIN_LAUNCH@@]]
local UNIX_PYTHON = [[@@UNIX_PYTHON@@]]

local dlg, status_label, lang_input
local is_windows = package.config:sub(1, 1) == "\\"

function descriptor()
  return {
    title = "SubFix - fix subtitle timing",
    version = "1.0",
    author = "SubFix",
    shortdesc = "SubFix",
    description = "Finds subtitles in your language and syncs them to the movie's audio, "
      .. "then loads them. Fixes offset, frame-rate drift and different cuts.",
    capabilities = {}
  }
end

local function set_status(text)
  if status_label then
    status_label:set_text(text)
    if dlg then dlg:update() end
  end
end

-- files: prefer VLC's UTF-8-safe file API (vlc.io, VLC 3+), fall back to plain Lua io
local function open_file(path, mode)
  if vlc.io and vlc.io.open then
    local ok, f = pcall(vlc.io.open, path, mode)
    if ok and f then return f end
  end
  return io.open(path, mode)
end

local function remove_file(path)
  if vlc.io and vlc.io.unlink then pcall(vlc.io.unlink, path) else os.remove(path) end
end

local function data_dir()
  return vlc.config.userdatadir()
end

local function sep()
  return is_windows and "\\" or "/"
end

local function is_ascii(s)
  return not s:find("[\128-\255]")
end

local function current_path()
  local item = vlc.input.item()
  if not item then return nil, "Start playing a video first." end
  local uri = item:uri()
  if not uri or not uri:match("^file://") then
    return nil, "SubFix works with video files on your computer (not streams)."
  end
  local path
  if vlc.strings.make_path then
    local ok, p = pcall(vlc.strings.make_path, uri)
    if ok and p then path = p end
  end
  if not path then
    path = vlc.strings.decode_uri(uri):gsub("^file://", "")
    if is_windows then
      path = path:gsub("^/(%a:)", "%1"):gsub("/", "\\")
    end
  end
  return path
end

local function shell_quote(s)
  return "'" .. s:gsub("'", "'\\''") .. "'"
end

local function status_path()
  return data_dir() .. sep() .. "subfix-status.txt"
end

local function read_status()
  local f = open_file(status_path(), "rb")
  if not f then return nil end
  local line = f:read("*l") or f:read("*a")
  f:close()
  if not line or line == "" then return nil end
  local parts = {}
  for p in (line .. "|"):gmatch("([^|]*)|") do table.insert(parts, p) end
  return parts
end

local function load_subtitle(path)
  local ok = pcall(vlc.input.add_subtitle, path, true)
  if not ok then ok = pcall(vlc.input.add_subtitle, path) end
  return ok
end

local function check_result(quiet)
  local st = read_status()
  if not st then
    if not quiet then set_status("Nothing yet - press 'Fix subtitles' first.") end
    return "none"
  end
  if st[1] == "DONE" then
    if load_subtitle(st[2]) then
      set_status("Loaded: " .. (st[3] or st[2]))
    else
      set_status("Ready, but VLC could not load it. Use Subtitle > Add Subtitle File: " .. st[2])
    end
    remove_file(status_path())
    return "done"
  elseif st[1] == "ERROR" then
    set_status("SubFix: " .. (st[2] or "failed"))
    remove_file(status_path())
    return "error"
  else
    set_status("Working: " .. (st[2] or "..."))
    return "running"
  end
end

local function launch(request_file)
  local cmd
  if is_windows then
    local req = request_file
    if not is_ascii(req) then
      -- Lua can't pass non-ASCII paths to Windows commands; let cmd.exe expand it instead
      req = "%APPDATA%\\vlc\\subfix-request.txt"
    end
    cmd = 'start "" /B ' .. WIN_LAUNCH .. ' --vlc-request "' .. req .. '"'
  else
    cmd = UNIX_PYTHON .. " -m subfix --vlc-request " .. shell_quote(request_file) .. " >/dev/null 2>&1 &"
  end
  return os.execute(cmd)
end

local function wait_for_result()
  -- VLC runs each extension in its own thread, so waiting here doesn't freeze the player.
  if not (vlc.misc and vlc.misc.mwait and vlc.misc.mdate) then
    set_status("Working... press 'Load result' in a minute.")
    return
  end
  local deadline = vlc.misc.mdate() + 20 * 60 * 1000000
  while vlc.misc.mdate() < deadline do
    vlc.misc.mwait(vlc.misc.mdate() + 1000000)
    local r = check_result(true)
    if r == "done" or r == "error" then return end
  end
  set_status("Still working - press 'Load result' later.")
end

function fix_subtitles()
  local path, err = current_path()
  if not path then set_status(err) return end
  local req = data_dir() .. sep() .. "subfix-request.txt"
  remove_file(status_path())
  local f = open_file(req, "wb")
  if not f then set_status("Could not write " .. req) return end
  f:write(path .. "\n" .. (lang_input and lang_input:get_text() or "") .. "\n")
  f:close()
  set_status("Starting SubFix...")
  launch(req)
  wait_for_result()
end

function load_result()
  check_result(false)
end

function activate()
  dlg = vlc.dialog("SubFix")
  dlg:add_label("Subtitle language(s) - leave empty for your SubFix default (examples: de   or   de,en):", 1, 1, 3, 1)
  lang_input = dlg:add_text_input("", 1, 2, 3, 1)
  dlg:add_button("Fix subtitles for this video", fix_subtitles, 1, 3, 1, 1)
  dlg:add_button("Load result", load_result, 2, 3, 1, 1)
  dlg:add_button("Close", close, 3, 3, 1, 1)
  status_label = dlg:add_label("Takes about a minute for a movie (the first time).", 1, 4, 3, 1)
  dlg:show()
end

function deactivate()
end

function close()
  vlc.deactivate()
end

function meta_changed()
end
