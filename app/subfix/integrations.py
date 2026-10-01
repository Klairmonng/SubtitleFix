"""Hooks into the operating system and VLC:
  * VLC extension (View > SubFix)            - Windows, macOS, Linux
  * Right-click > Send to > SubFix           - Windows
  * Start menu + desktop shortcut            - Windows
  * SubFix.app droplet (drag videos onto it) - macOS
  * App menu entry + "Open with SubFix"      - Linux
"""
from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import List

HERE = Path(__file__).resolve().parent


def _python_gui() -> Path:
    exe = Path(sys.executable)
    if platform.system() == "Windows":
        w = exe.with_name("pythonw.exe")
        return w if w.exists() else exe
    return exe


def _win_launch_command() -> str:
    """Command (quoted) that starts SubFix without a console window, for the VLC extension."""
    exe = str(_python_gui())
    local = os.environ.get("LOCALAPPDATA", "")
    if local and exe.lower().startswith(local.lower()):
        exe = "%LOCALAPPDATA%" + exe[len(local):]  # cmd.exe expands it -> works with any user name
    return f'"{exe}" -m subfix'


def vlc_extension_dirs() -> List[Path]:
    home = Path.home()
    system = platform.system()
    if system == "Windows":
        return [Path(os.environ.get("APPDATA") or home / "AppData" / "Roaming") / "vlc" / "lua" / "extensions"]
    if system == "Darwin":
        return [home / "Library" / "Application Support" / "org.videolan.vlc" / "lua" / "extensions"]
    dirs = [home / ".local" / "share" / "vlc" / "lua" / "extensions"]
    return dirs


def install_vlc_extension() -> List[str]:
    template = (HERE / "vlc" / "subfix.lua").read_text(encoding="utf-8")
    text = template.replace("@@WIN_LAUNCH@@", _win_launch_command())
    text = text.replace("@@UNIX_PYTHON@@", "'" + str(Path(sys.executable)).replace("'", "'\\''") + "'")
    out = []
    for d in vlc_extension_dirs():
        try:
            d.mkdir(parents=True, exist_ok=True)
            (d / "subfix.lua").write_text(text, encoding="utf-8")
            out.append(f"VLC extension installed: {d / 'subfix.lua'}  (restart VLC, then View > SubFix)")
        except Exception as e:
            out.append(f"Could not install the VLC extension in {d}: {e}")
    if platform.system() == "Linux":
        if (Path.home() / "snap" / "vlc").exists() or (Path.home() / ".var" / "app" / "org.videolan.VLC").exists():
            out.append("Note: VLC from Snap/Flatpak is sandboxed and cannot start SubFix. Use the "
                       "'Open with SubFix' menu entry instead (the subtitles then load automatically).")
    return out


# --- Windows ------------------------------------------------------------------------------
def _ps_quote(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def _win_shortcut(lnk: Path, target: Path, args: str, description: str, icon: str = "") -> None:
    ps = (
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut(" + _ps_quote(str(lnk)) + ");"
        "$s.TargetPath=" + _ps_quote(str(target)) + ";"
        "$s.Arguments=" + _ps_quote(args) + ";"
        "$s.Description=" + _ps_quote(description) + ";"
        "$s.WorkingDirectory=" + _ps_quote(str(Path.home())) + ";"
        + ("$s.IconLocation=" + _ps_quote(icon) + ";" if icon else "")
        + "$s.Save()"
    )
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
                   check=True, capture_output=True, creationflags=0x08000000)


def install_windows() -> List[str]:
    out = []
    pyw = _python_gui()
    appdata = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    icon = str(HERE / "assets" / "subfix.ico") if (HERE / "assets" / "subfix.ico").exists() else ""
    targets = [
        (appdata / "Microsoft" / "Windows" / "SendTo" / "SubFix (fix subtitles).lnk", "-m subfix --gui --auto",
         "Find and sync subtitles for the selected videos", "Right-click a video > Send to > SubFix"),
        (appdata / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "SubFix.lnk", "-m subfix --gui",
         "SubFix - subtitles that fit", "Start menu: SubFix"),
    ]
    desktop = Path.home() / "Desktop"
    if desktop.exists():
        targets.append((desktop / "SubFix.lnk", "-m subfix --gui", "SubFix - subtitles that fit",
                        "Desktop shortcut (you can also drop videos onto it)"))
    for lnk, args, desc, label in targets:
        try:
            lnk.parent.mkdir(parents=True, exist_ok=True)
            _win_shortcut(lnk, pyw, args, desc, icon)
            out.append(f"Added: {label}")
        except Exception as e:
            out.append(f"Could not add {label}: {e}")
    return out


# --- macOS --------------------------------------------------------------------------------
def install_macos() -> List[str]:
    apps = Path.home() / "Applications"
    apps.mkdir(exist_ok=True)
    app = apps / "SubFix.app"
    py = str(Path(sys.executable))
    script = f'''
on run
    do shell script quoted form of "{py}" & " -m subfix --gui > /dev/null 2>&1 &"
end run

on open theFiles
    set args to ""
    repeat with f in theFiles
        set args to args & " " & quoted form of POSIX path of f
    end repeat
    do shell script quoted form of "{py}" & " -m subfix --gui --auto" & args & " > /dev/null 2>&1 &"
end open
'''
    try:
        if app.exists():
            shutil.rmtree(app)
        subprocess.run(["osacompile", "-o", str(app), "-e", script], check=True, capture_output=True)
        return [f"Added {app} - open it, or drag videos onto its icon (you can keep it in the Dock)."]
    except Exception as e:
        return [f"Could not create SubFix.app: {e}"]


# --- Linux --------------------------------------------------------------------------------
def install_linux() -> List[str]:
    apps = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "applications"
    apps.mkdir(parents=True, exist_ok=True)
    py = str(Path(sys.executable))
    if " " in py:
        py = '"' + py + '"'
    desktop = f"""[Desktop Entry]
Type=Application
Name=SubFix
GenericName=Subtitle finder and syncer
Comment=Find subtitles in your language and fix their timing
Exec={py} -m subfix --gui --auto %F
Icon=media-playback-start
Terminal=false
Categories=AudioVideo;Video;Utility;
MimeType=video/x-matroska;video/mp4;video/x-msvideo;video/quicktime;video/webm;video/mpeg;video/x-ms-wmv;video/x-flv;video/mp2t;video/x-m4v;
"""
    p = apps / "subfix.desktop"
    p.write_text(desktop, encoding="utf-8")
    try:
        subprocess.run(["update-desktop-database", str(apps)], capture_output=True)
    except Exception:
        pass
    return [f"Added app menu entry and 'Open with > SubFix' for videos ({p})"]


def install_all() -> List[str]:
    lines = install_vlc_extension()
    system = platform.system()
    if system == "Windows":
        lines += install_windows()
    elif system == "Darwin":
        lines += install_macos()
    else:
        lines += install_linux()
    return lines


def uninstall_all() -> List[str]:
    """Remove everything install_all() added (settings and the app folder are left to the uninstaller)."""
    out = []
    targets = [d / "subfix.lua" for d in vlc_extension_dirs()]
    system = platform.system()
    if system == "Windows":
        appdata = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
        targets += [
            appdata / "Microsoft" / "Windows" / "SendTo" / "SubFix (fix subtitles).lnk",
            appdata / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "SubFix.lnk",
            Path.home() / "Desktop" / "SubFix.lnk",
        ]
    elif system == "Darwin":
        app = Path.home() / "Applications" / "SubFix.app"
        if app.exists():
            shutil.rmtree(app, ignore_errors=True)
            out.append(f"Removed {app}")
    else:
        targets.append(Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "applications" / "subfix.desktop")
    for t in targets:
        try:
            if t.exists():
                t.unlink()
                out.append(f"Removed {t}")
        except OSError as e:
            out.append(f"Could not remove {t}: {e}")
    return out
