#!/bin/bash
# SubFix installer for Linux:  bash install-linux.sh
cd "$(dirname "$0")" || exit 1
HERE="$(pwd)"
APPDIR="${XDG_DATA_HOME:-$HOME/.local/share}/subfix"
VENV="$APPDIR/venv"

echo
echo "   SubFix - subtitles that fit"
echo "   ==========================="
echo

find_python() {
  local v c
  for v in 3.13 3.12 3.11 3.10; do
    c="$(command -v "python$v" 2>/dev/null)"
    if [ -n "$c" ] && "$c" -c "import tkinter, venv, ensurepip" >/dev/null 2>&1; then
      echo "$c"; return 0
    fi
  done
  return 1
}

PY="$(find_python)"
if [ -z "$PY" ]; then
  echo "   No Python 3.10-3.13 with Tkinter and venv found."
  echo "   Debian/Ubuntu/Mint:  sudo apt install python3 python3-venv python3-tk"
  echo "   Fedora:              sudo dnf install python3 python3-tkinter"
  echo "   Arch:                sudo pacman -S python tk"
  read -r -p "   Or download a private Python 3.12 automatically with 'uv' (astral.sh)? [y/N] " a
  if [[ "$a" =~ ^[Yy] ]]; then
    UV="$HOME/.local/bin/uv"
    [ -x "$UV" ] || curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh
    [ -x "$UV" ] && "$UV" python install 3.12 && PY="$("$UV" python find 3.12)"
  fi
fi
[ -z "$PY" ] && exit 1
echo "   Using Python: $PY"

set -e
mkdir -p "$APPDIR"
"$PY" -m venv --clear "$VENV"
"$VENV/bin/python" -m pip install --disable-pip-version-check -q --upgrade pip
echo "   Installing SubFix and its helpers..."
"$VENV/bin/python" -m pip install --disable-pip-version-check "$HERE/app"
"$VENV/bin/python" -m pip install --disable-pip-version-check -q tkinterdnd2 >/dev/null 2>&1 || true
set +e

read -r -t 60 -p "   Install the optional AI add-on (about 300 MB)? [y/N] " ai
if [[ "$ai" =~ ^[Yy] ]]; then
  "$VENV/bin/python" -m pip install --disable-pip-version-check faster-whisper || echo "   (AI add-on failed - SubFix works without it.)"
fi

"$VENV/bin/python" -m subfix --install-integrations
mkdir -p "$HOME/.local/bin"
ln -sf "$VENV/bin/subfix" "$HOME/.local/bin/subfix"
echo
echo "   Done. Start 'SubFix' from your app menu, right-click a video > Open with > SubFix,"
echo "   use 'subfix MOVIE.mkv -l de' in a terminal, or in VLC: View > SubFix (restart VLC once)."
