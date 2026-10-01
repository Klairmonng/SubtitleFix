"""The SubFix window (Tkinter - ships with Python on Windows and macOS)."""
from __future__ import annotations

import logging
import os
import platform
import queue
import subprocess
import sys
import threading
import traceback
from pathlib import Path
from typing import List, Optional

import tkinter as tk
from tkinter import filedialog, messagebox, ttk

from . import __version__, ai
from .config import Settings, app_dir
from .languages import choice_for, choices, from_choice, parse_language

log = logging.getLogger("subfix")
NONE_CHOICE = "(none)"

try:  # optional drag & drop support
    from tkinterdnd2 import DND_FILES, TkinterDnD  # type: ignore

    _DND = True
except Exception:  # pragma: no cover
    _DND = False


def _open_path(p: Path) -> None:
    try:
        if platform.system() == "Windows":
            os.startfile(str(p))  # type: ignore[attr-defined]
        elif platform.system() == "Darwin":
            subprocess.Popen(["open", str(p)])
        else:
            subprocess.Popen(["xdg-open", str(p)])
    except Exception as e:
        messagebox.showerror("SubFix", f"Could not open {p}:\n{e}")


class SettingsDialog(tk.Toplevel):
    def __init__(self, master: "App"):
        super().__init__(master.root)
        self.app = master
        s = master.settings
        self.title("SubFix settings")
        self.transient(master.root)
        self.resizable(False, False)
        pad = {"padx": 10, "pady": 4}
        frm = ttk.Frame(self, padding=12)
        frm.grid(sticky="nsew")

        row = 0
        ttk.Label(frm, text="OpenSubtitles.com account (optional, free)", font=("", 10, "bold")).grid(
            row=row, column=0, columnspan=2, sticky="w", pady=(0, 2))
        row += 1
        ttk.Label(frm, text="Works without an account. An account raises the daily download limit.\n"
                            "Stored in plain text in your user settings on this computer.",
                  foreground="#666").grid(row=row, column=0, columnspan=2, sticky="w")
        row += 1
        self.user = tk.StringVar(value=s.opensubtitles_username)
        self.pw = tk.StringVar(value=s.opensubtitles_password)
        self.key = tk.StringVar(value=s.opensubtitles_apikey)
        for label, var, show in (("Username", self.user, ""), ("Password", self.pw, "•"), ("API key (optional)", self.key, "")):
            ttk.Label(frm, text=label).grid(row=row, column=0, sticky="w", **pad)
            ttk.Entry(frm, textvariable=var, width=34, show=show).grid(row=row, column=1, sticky="we", **pad)
            row += 1

        ttk.Separator(frm).grid(row=row, column=0, columnspan=2, sticky="we", pady=8)
        row += 1
        ttk.Label(frm, text="Saving", font=("", 10, "bold")).grid(row=row, column=0, columnspan=2, sticky="w")
        row += 1
        self.naming = tk.StringVar(value=s.naming)
        ttk.Radiobutton(frm, text="Movie.srt for the first language (works in every player, incl. Windows Media Player)",
                        variable=self.naming, value="plain").grid(row=row, column=0, columnspan=2, sticky="w")
        row += 1
        ttk.Radiobutton(frm, text="Movie.de.srt / Movie.en.srt (language in the file name)",
                        variable=self.naming, value="lang").grid(row=row, column=0, columnspan=2, sticky="w")
        row += 1

        ttk.Separator(frm).grid(row=row, column=0, columnspan=2, sticky="we", pady=8)
        row += 1
        ttk.Label(frm, text="Syncing", font=("", 10, "bold")).grid(row=row, column=0, columnspan=2, sticky="w")
        row += 1
        self.cuts = tk.BooleanVar(value=s.fix_cuts)
        ttk.Checkbutton(frm, text="Also fix jumps caused by a different cut (added/removed scenes, ad breaks)",
                        variable=self.cuts).grid(row=row, column=0, columnspan=2, sticky="w")
        row += 1
        self.redo = tk.BooleanVar(value=s.reprocess)
        ttk.Checkbutton(frm, text="Re-do videos that SubFix already handled", variable=self.redo).grid(
            row=row, column=0, columnspan=2, sticky="w")
        row += 1
        ttk.Label(frm, text="Downloads to try per language").grid(row=row, column=0, sticky="w", **pad)
        self.maxc = tk.IntVar(value=int(s.max_candidates))
        ttk.Spinbox(frm, from_=1, to=10, textvariable=self.maxc, width=5).grid(row=row, column=1, sticky="w", **pad)
        row += 1
        ttk.Label(frm, text="AI model (if the AI add-on is installed)").grid(row=row, column=0, sticky="w", **pad)
        self.model = tk.StringVar(value=s.whisper_model)
        ttk.Combobox(frm, textvariable=self.model, values=["tiny", "base", "small", "medium", "large-v3"],
                     width=12, state="readonly").grid(row=row, column=1, sticky="w", **pad)
        row += 1

        ttk.Separator(frm).grid(row=row, column=0, columnspan=2, sticky="we", pady=8)
        row += 1
        bar = ttk.Frame(frm)
        bar.grid(row=row, column=0, columnspan=2, sticky="we")
        ttk.Button(bar, text="Install VLC extension / right-click menu", command=self.integrations).pack(side="left")
        ttk.Button(bar, text="Open log folder", command=lambda: _open_path(app_dir())).pack(side="left", padx=6)
        row += 1
        bar2 = ttk.Frame(frm)
        bar2.grid(row=row, column=0, columnspan=2, sticky="e", pady=(12, 0))
        ttk.Button(bar2, text="Cancel", command=self.destroy).pack(side="right")
        ttk.Button(bar2, text="Save", command=self.save).pack(side="right", padx=6)
        self.grab_set()

    def integrations(self):
        from .integrations import install_all

        try:
            lines = install_all()
            messagebox.showinfo("SubFix", "\n".join(lines) or "Done.", parent=self)
        except Exception as e:
            messagebox.showerror("SubFix", f"Could not install: {e}", parent=self)

    def save(self):
        s = self.app.settings
        s.opensubtitles_username = self.user.get().strip()
        s.opensubtitles_password = self.pw.get()
        s.opensubtitles_apikey = self.key.get().strip()
        s.naming = self.naming.get()
        s.fix_cuts = bool(self.cuts.get())
        s.reprocess = bool(self.redo.get())
        try:
            s.max_candidates = max(1, min(10, int(self.maxc.get())))
        except Exception:
            pass
        s.whisper_model = self.model.get() or "small"
        s.save()
        self.destroy()


class App:
    def __init__(self, paths: List[Path], auto_start: bool = False):
        if platform.system() == "Windows":
            try:
                import ctypes

                ctypes.windll.shcore.SetProcessDpiAwareness(1)
            except Exception:
                pass
        self.root = TkinterDnD.Tk() if _DND else tk.Tk()
        self.root.title(f"SubFix {__version__} - subtitles that fit")
        self.root.minsize(640, 560)
        self.settings = Settings.load()
        self.queue: "queue.Queue" = queue.Queue()
        self.worker: Optional[threading.Thread] = None
        self.stop_event = threading.Event()
        self.videos: List[Path] = []
        self.last_outputs: List[Path] = []
        self._style()
        self._build()
        self.add_paths(paths)
        self.root.after(100, self._poll)
        if auto_start and self.videos:
            self.root.after(400, self.start)

    # ---------------------------------------------------------------- layout
    def _style(self):
        st = ttk.Style(self.root)
        if platform.system() == "Linux" and "clam" in st.theme_names():
            st.theme_use("clam")
        st.configure("Big.TButton", font=("", 11, "bold"), padding=(18, 8))
        st.configure("Head.TLabel", font=("", 11, "bold"))
        st.configure("Horizontal.TProgressbar", background="#2f6fde")

    def _build(self):
        root = self.root
        outer = ttk.Frame(root, padding=14)
        outer.pack(fill="both", expand=True)
        outer.columnconfigure(0, weight=1)

        ttk.Label(outer, text="1   Videos", style="Head.TLabel").grid(row=0, column=0, sticky="w")
        vf = ttk.Frame(outer)
        vf.grid(row=1, column=0, sticky="nsew", pady=(4, 2))
        vf.columnconfigure(0, weight=1)
        self.listbox = tk.Listbox(vf, height=6, selectmode="extended", activestyle="none")
        self.listbox.grid(row=0, column=0, sticky="nsew")
        sb = ttk.Scrollbar(vf, orient="vertical", command=self.listbox.yview)
        sb.grid(row=0, column=1, sticky="ns")
        self.listbox.configure(yscrollcommand=sb.set)
        if _DND:
            self.listbox.drop_target_register(DND_FILES)
            self.listbox.dnd_bind("<<Drop>>", self._on_drop)
        bf = ttk.Frame(outer)
        bf.grid(row=2, column=0, sticky="w")
        ttk.Button(bf, text="Add videos...", command=self.pick_files).pack(side="left")
        ttk.Button(bf, text="Add folder (e.g. a season)...", command=self.pick_folder).pack(side="left", padx=6)
        ttk.Button(bf, text="Remove", command=self.remove_selected).pack(side="left")
        hint = "Tip: you can also drag videos into the list." if _DND else ""
        ttk.Label(bf, text=hint, foreground="#777").pack(side="left", padx=10)

        ttk.Label(outer, text="2   Subtitle language", style="Head.TLabel").grid(row=3, column=0, sticky="w", pady=(14, 0))
        lf = ttk.Frame(outer)
        lf.grid(row=4, column=0, sticky="w", pady=4)
        langs = self.settings.languages or ["en"]
        l1 = parse_language(langs[0])
        l2 = parse_language(langs[1]) if len(langs) > 1 else None
        self.lang1 = tk.StringVar(value=choice_for(l1) if l1 else choices()[0])
        self.lang2 = tk.StringVar(value=choice_for(l2) if l2 else NONE_CHOICE)
        ttk.Label(lf, text="Subtitles in").grid(row=0, column=0, sticky="w")
        ttk.Combobox(lf, textvariable=self.lang1, values=choices(), width=34).grid(row=0, column=1, padx=8, sticky="w")
        ttk.Label(lf, text="Also (optional)").grid(row=1, column=0, sticky="w", pady=(4, 0))
        ttk.Combobox(lf, textvariable=self.lang2, values=[NONE_CHOICE] + choices(), width=34).grid(
            row=1, column=1, padx=8, pady=(4, 0), sticky="w")

        ttk.Label(outer, text="3   Options", style="Head.TLabel").grid(row=5, column=0, sticky="w", pady=(14, 0))
        of = ttk.Frame(outer)
        of.grid(row=6, column=0, sticky="we", pady=4)
        of.columnconfigure(1, weight=1)
        self.online = tk.BooleanVar(value=self.settings.search_online)
        ttk.Checkbutton(of, text="Search subtitle sites if needed", variable=self.online).grid(row=0, column=0, columnspan=3, sticky="w")
        self.use_ai = tk.BooleanVar(value=self.settings.ai_fallback and ai.available())
        ai_text = "If nothing fits, create subtitles from the audio with AI"
        if not ai.available():
            ai_text += "  (AI add-on not installed)"
        cb = ttk.Checkbutton(of, text=ai_text, variable=self.use_ai)
        cb.grid(row=1, column=0, columnspan=3, sticky="w")
        if not ai.available():
            cb.state(["disabled"])
        ttk.Label(of, text="Use my own subtitle file:").grid(row=2, column=0, sticky="w", pady=(6, 0))
        self.user_sub = tk.StringVar()
        ttk.Entry(of, textvariable=self.user_sub).grid(row=2, column=1, sticky="we", padx=6, pady=(6, 0))
        ttk.Button(of, text="Browse...", command=self.pick_sub).grid(row=2, column=2, pady=(6, 0))
        ttk.Label(of, text="(optional - only for a single video; leave empty to let SubFix find one)",
                  foreground="#777").grid(row=3, column=1, sticky="w", padx=6)

        af = ttk.Frame(outer)
        af.grid(row=7, column=0, sticky="we", pady=(14, 6))
        self.go_btn = ttk.Button(af, text="Fix subtitles", style="Big.TButton", command=self.start)
        self.go_btn.pack(side="left")
        self.stop_btn = ttk.Button(af, text="Stop", command=self.stop)
        self.stop_btn.pack(side="left", padx=8)
        self.stop_btn.state(["disabled"])
        self.open_btn = ttk.Button(af, text="Open folder", command=self.open_folder)
        self.open_btn.pack(side="left")
        self.open_btn.state(["disabled"])
        ttk.Button(af, text="Settings...", command=lambda: SettingsDialog(self)).pack(side="right")

        self.pbar = ttk.Progressbar(outer, mode="determinate", maximum=1000)
        self.pbar.grid(row=8, column=0, sticky="we")
        self.status = tk.StringVar(value="Add a video, choose your language, press 'Fix subtitles'.")
        ttk.Label(outer, textvariable=self.status, foreground="#444").grid(row=9, column=0, sticky="w", pady=(4, 4))

        tf = ttk.Frame(outer)
        tf.grid(row=10, column=0, sticky="nsew")
        outer.rowconfigure(10, weight=1)
        tf.columnconfigure(0, weight=1)
        tf.rowconfigure(0, weight=1)
        import tkinter.font as tkfont

        mono = tkfont.nametofont("TkFixedFont").copy()
        mono_bold = mono.copy()
        mono_bold.configure(weight="bold")
        self._fonts = (mono, mono_bold)  # keep references
        self.text = tk.Text(tf, height=12, wrap="word", state="disabled", relief="flat",
                            background="#f6f6f6", foreground="#222", font=mono)
        self.text.grid(row=0, column=0, sticky="nsew")
        tsb = ttk.Scrollbar(tf, orient="vertical", command=self.text.yview)
        tsb.grid(row=0, column=1, sticky="ns")
        self.text.configure(yscrollcommand=tsb.set)
        self.text.tag_configure("ok", foreground="#127a2c")
        self.text.tag_configure("bad", foreground="#b3261e")
        self.text.tag_configure("head", font=mono_bold)

    # ---------------------------------------------------------------- inputs
    def add_paths(self, paths):
        from .core import find_videos

        for v in find_videos(Path(p) for p in paths):
            v = v.resolve()
            if v not in self.videos:
                self.videos.append(v)
                self.listbox.insert("end", f"{v.name}    ({v.parent})")

    def _on_drop(self, event):
        self.add_paths(self.root.tk.splitlist(event.data))

    def pick_files(self):
        from .media import VIDEO_EXTENSIONS

        exts = " ".join(f"*{e}" for e in sorted(VIDEO_EXTENSIONS))
        files = filedialog.askopenfilenames(title="Choose videos", filetypes=[("Videos", exts), ("All files", "*.*")])
        self.add_paths(files)

    def pick_folder(self):
        d = filedialog.askdirectory(title="Choose a folder with videos")
        if d:
            self.add_paths([d])

    def pick_sub(self):
        f = filedialog.askopenfilename(title="Choose a subtitle file",
                                       filetypes=[("Subtitles", "*.srt *.ass *.ssa *.vtt *.sub *.txt"), ("All files", "*.*")])
        if f:
            self.user_sub.set(f)

    def remove_selected(self):
        for i in reversed(self.listbox.curselection()):
            self.listbox.delete(i)
            del self.videos[i]

    def open_folder(self):
        if self.last_outputs:
            _open_path(self.last_outputs[-1].parent)

    # ---------------------------------------------------------------- work
    def log(self, msg: str, tag: str = ""):
        self.text.configure(state="normal")
        self.text.insert("end", msg + "\n", tag)
        self.text.see("end")
        self.text.configure(state="disabled")

    def start(self):
        if self.worker and self.worker.is_alive():
            return
        if not self.videos:
            messagebox.showinfo("SubFix", "Add at least one video first.")
            return
        l1 = from_choice(self.lang1.get())
        if l1 is None:
            messagebox.showerror("SubFix", f"Unknown language: {self.lang1.get()}")
            return
        langs = [l1]
        if self.lang2.get() and self.lang2.get() != NONE_CHOICE:
            l2 = from_choice(self.lang2.get())
            if l2 is None:
                messagebox.showerror("SubFix", f"Unknown language: {self.lang2.get()}")
                return
            if str(l2) != str(l1):
                langs.append(l2)
        user_sub = Path(self.user_sub.get()) if self.user_sub.get().strip() else None
        if user_sub and len(self.videos) != 1:
            messagebox.showerror("SubFix", "Your own subtitle file can only be used with a single video.")
            return
        if user_sub and not user_sub.exists():
            messagebox.showerror("SubFix", f"File not found: {user_sub}")
            return
        s = self.settings
        s.languages = [str(lang) for lang in langs]
        s.search_online = bool(self.online.get())
        s.ai_fallback = bool(self.use_ai.get())
        s.save()
        self.stop_event.clear()
        self.go_btn.state(["disabled"])
        self.stop_btn.state(["!disabled"])
        self.pbar["value"] = 0
        self.last_outputs = []
        videos = list(self.videos)
        self.worker = threading.Thread(target=self._work, args=(videos, langs, user_sub), daemon=True)
        self.worker.start()

    def stop(self):
        self.stop_event.set()
        self.status.set("Stopping after the current step...")

    def _work(self, videos, langs, user_sub):
        from .core import Cancelled, SubFix

        q = self.queue
        n = len(videos)
        state = {"i": 0}

        def progress(f):
            if f is not None:
                q.put(("progress", (state["i"] + f) / n))

        fixer = SubFix(Settings.load(), report=lambda m: q.put(("log", m)), progress=progress, stop=self.stop_event)
        ok = bad = 0
        try:
            for i, v in enumerate(videos):
                state["i"] = i
                q.put(("status", f"Working on {v.name} ({i + 1} of {n})..."))
                try:
                    outs = fixer.process(v, langs, user_sub=user_sub)
                except Cancelled:
                    raise
                except Exception as e:
                    log.exception("processing failed")
                    q.put(("result", (False, f"{v.name}: {e}", None)))
                    bad += 1
                    continue
                for o in outs:
                    q.put(("result", (o.ok, o.summary(), o.out_path)))
                    ok += o.ok
                    bad += not o.ok
            q.put(("done", f"Finished: {ok} subtitle(s) ready" + (f", {bad} problem(s)" if bad else "") +
                   ". Just open the video in your player."))
        except Cancelled:
            q.put(("done", "Stopped."))
        except Exception:
            log.exception("worker crashed")
            q.put(("log", traceback.format_exc()))
            q.put(("done", "Something went wrong - see the log above."))

    def _poll(self):
        try:
            while True:
                kind, payload = self.queue.get_nowait()
                if kind == "log":
                    self.log(payload, "head" if payload.startswith("▶") else "")
                elif kind == "progress":
                    self.pbar["value"] = int(max(0.0, min(1.0, payload)) * 1000)
                elif kind == "status":
                    self.status.set(payload)
                elif kind == "result":
                    ok, text, out = payload
                    self.log(("✔ " if ok else "✘ ") + text, "ok" if ok else "bad")
                    if ok and out:
                        self.last_outputs.append(out)
                        self.open_btn.state(["!disabled"])
                elif kind == "done":
                    self.status.set(payload)
                    self.pbar["value"] = 1000
                    self.go_btn.state(["!disabled"])
                    self.stop_btn.state(["disabled"])
        except queue.Empty:
            pass
        self.root.after(100, self._poll)

    def run(self):
        self.root.mainloop()


def run_gui(paths: List[Path], auto_start: bool = False) -> int:
    App(paths, auto_start=auto_start).run()
    return 0


def main() -> None:
    from .cli import main as cli_main

    sys.exit(cli_main(["--gui"] + sys.argv[1:]))
