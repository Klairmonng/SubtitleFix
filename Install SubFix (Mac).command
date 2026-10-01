#!/bin/bash
# SubFix installer for macOS - double-click this file (if macOS refuses: right-click > Open).
cd "$(dirname "$0")" || exit 1
HERE="$(pwd)"
APPDIR="$HOME/Library/Application Support/SubFix"
VENV="$APPDIR/venv"

echo
echo "   SubFix - subtitles that fit"
echo "   ==========================="
echo "   Installs SubFix for your user (no admin password needed)."
echo "   It adds SubFix.app to your Applications folder and 'View > SubFix' inside VLC."
echo

find_python() {
  local v c
  for v in 3.13 3.12 3.11 3.10; do
    for c in "/Library/Frameworks/Python.framework/Versions/$v/bin/python$v" \
             "/opt/homebrew/bin/python$v" "/usr/local/bin/python$v" "$(command -v "python$v" 2>/dev/null)"; do
      if [ -n "$c" ] && [ -x "$c" ] && "$c" -c "import tkinter; tkinter.Tcl()" >/dev/null 2>&1; then
        echo "$c"; return 0
      fi
    done
  done
  return 1
}

PY="$(find_python)"
if [ -z "$PY" ]; then
  echo "   Python 3.10-3.13 (with Tkinter) was not found on this Mac."
  read -r -p "   Download a private copy of Python 3.12 automatically (uses 'uv' from astral.sh)? [Y/n] " a
  if [[ ! "$a" =~ ^[Nn] ]]; then
    UV="$HOME/.local/bin/uv"
    if [ ! -x "$UV" ]; then
      curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh || true
    fi
    if [ -x "$UV" ]; then
      "$UV" python install 3.12 && PY="$("$UV" python find 3.12)"
    fi
  fi
fi
if [ -z "$PY" ]; then
  echo
  echo "   Please install Python 3.12 from https://www.python.org/downloads/macos/"
  echo "   (the macOS installer), then double-click this file again."
  open "https://www.python.org/downloads/macos/"
  read -r -p "   Press Enter to close." _
  exit 1
fi
echo "   Using Python: $PY"
echo

set -e
echo "   [1/4] Creating SubFix's own Python environment..."
mkdir -p "$APPDIR"
"$PY" -m venv --clear "$VENV"
"$VENV/bin/python" -m pip install --disable-pip-version-check -q --upgrade pip
echo "   [2/4] Downloading and installing SubFix and its helpers (a few minutes)..."
"$VENV/bin/python" -m pip install --disable-pip-version-check "$HERE/app"
"$VENV/bin/python" -m pip install --disable-pip-version-check -q tkinterdnd2 >/dev/null 2>&1 || true
set +e

echo
echo "   Optional: the AI add-on creates subtitles from the movie's audio when none can be"
echo "   found online (about 300 MB, slow on older Macs). You can skip it."
read -r -t 60 -p "   Install the AI add-on? [y/N] " ai
if [[ "$ai" =~ ^[Yy] ]]; then
  "$VENV/bin/python" -m pip install --disable-pip-version-check faster-whisper || \
    echo "   (The AI add-on could not be installed - SubFix works fine without it.)"
fi

echo
echo "   [3/4] Adding SubFix.app and the VLC extension..."
"$VENV/bin/python" -m subfix --install-integrations
echo
echo "   [4/4] Done! Starting SubFix..."
open "$HOME/Applications/SubFix.app" 2>/dev/null || ("$VENV/bin/python" -m subfix --gui >/dev/null 2>&1 &)
echo
echo "   How to use it:"
echo "     * Drag a video onto SubFix.app (Applications folder - you can keep it in the Dock)"
echo "     * or open SubFix and add videos"
echo "     * or in VLC while a movie plays: VLC menu > Extensions > SubFix (restart VLC once first)"
echo
read -r -p "   Press Enter to close this window." _
