#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Reckon tray for Linux (serve-dashboard-tray, D5).

Runs only where the system already has the GObject bindings for AppIndicator (AyatanaAppIndicator3 or
AppIndicator3); otherwise it says so and exits, and `reckon-companion serve open` is the way in. It mirrors the
Windows tray's menu with the same API calls. The token is read from the state folder into memory and used only in
the Authorization header: it is never written, printed or logged.

  python3 reckon-tray.py [--state-root DIR] [--node node] [--companion PATH] [--check]
"""
import argparse
import base64
import calendar
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
PETS = os.path.join(REPO, "core", "scripts", "lib", "serve-ui", "pets")
ICONS = {
    "down": "pet-robot-cancelled", "idle": "pet-cat-idle", "paused": "pet-cat-idle", "working": "pet-fox-working",
    "waiting": "pet-owl-waiting", "failed": "pet-dog-failed", "done": "pet-dog-done",
}


def load_bindings():
    """(Gtk, GLib, AppIndicator, Notify|None) or None when the bindings are not installed."""
    try:
        import gi  # noqa: PLC0415 - optional system package
    except ImportError:
        return None
    indicator = None
    for name in ("AyatanaAppIndicator3", "AppIndicator3"):
        try:
            gi.require_version(name, "0.1")
            gi.require_version("Gtk", "3.0")
            module = __import__("gi.repository", fromlist=[name])
            indicator = getattr(module, name)
            break
        except (ValueError, ImportError, AttributeError):
            continue
    if indicator is None:
        return None
    from gi.repository import GLib, Gtk  # noqa: PLC0415
    notify = None
    try:
        gi.require_version("Notify", "0.7")
        from gi.repository import Notify  # noqa: PLC0415
        Notify.init("Reckon")
        notify = Notify
    except (ValueError, ImportError):
        notify = None
    return Gtk, GLib, indicator, notify


def default_state_root():
    data = os.environ.get("CLAUDE_PLUGIN_DATA")
    return os.path.join(data, "state") if data else os.path.join(tempfile.gettempdir(), "reckon-companion")


class Service:
    def __init__(self, state_root):
        self.dir = os.path.join(state_root, "serve")

    def info(self):
        try:
            with open(os.path.join(self.dir, "serve.json"), encoding="utf-8") as f:
                port = int(json.load(f)["port"])
            with open(os.path.join(self.dir, "token"), encoding="utf-8") as f:
                secret = f.read().strip()
            return port, secret
        except (OSError, ValueError, KeyError):
            return None

    def call(self, method, path):
        found = self.info()
        if not found:
            return None
        port, secret = found
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method, data=b"" if method == "POST" else None,
                                     headers={"Authorization": "Bearer " + secret, "X-Reckon-Client": "tray"})
        try:
            with urllib.request.urlopen(req, timeout=4) as r:
                return json.loads(r.read().decode("utf-8") or "{}")
        except (OSError, ValueError):
            return None

    def post_json(self, path, body, timeout=4):
        """A POST with a JSON body (the pet's settings), or None."""
        found = self.info()
        if not found:
            return None
        port, secret = found
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method="POST", data=json.dumps(body).encode("utf-8"),
                                     headers={"Authorization": "Bearer " + secret, "X-Reckon-Client": "tray", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8") or "{}")
        except (OSError, ValueError):
            return None

    def post_result(self, path, body, timeout=8):
        """A POST with a JSON body that keeps the service's refusal text: (ok, data, error). Safe on a worker thread."""
        found = self.info()
        if not found:
            return False, None, "The service is not running."
        port, secret = found
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method="POST", data=json.dumps(body).encode("utf-8"),
                                     headers={"Authorization": "Bearer " + secret, "X-Reckon-Client": "tray", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return True, json.loads(r.read().decode("utf-8") or "{}"), ""
        except urllib.error.HTTPError as e:
            why = "The service refused it."
            try:
                why = str(json.loads(e.read().decode("utf-8")).get("error") or why)
            except (OSError, ValueError, AttributeError):
                pass
            return False, None, why
        except (OSError, ValueError) as e:
            return False, None, f"The service did not answer ({type(e).__name__})."

    def fetch(self, path):
        """The raw bytes of a GET (the pet's icons), or None."""
        found = self.info()
        if not found:
            return None
        port, secret = found
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"Authorization": "Bearer " + secret, "X-Reckon-Client": "tray"})
        try:
            with urllib.request.urlopen(req, timeout=4) as r:
                return r.read(512 * 1024)
        except OSError:
            return None

    def dashboard_link(self, target=""):
        found = self.info()
        minted = self.call("POST", "/api/login-code")
        if not found or not minted:
            return None
        query = {"code": minted["code"]}
        if target:
            query["next"] = target
        return f"http://127.0.0.1:{found[0]}/login?{urllib.parse.urlencode(query)}"


def minutes_since(iso):
    """Minutes since an ISO 8601 UTC timestamp (the API's `completedAt`)."""
    try:
        return (time.time() - calendar.timegm(time.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S"))) / 60
    except (TypeError, ValueError):
        return 1e9


def main():
    parser = argparse.ArgumentParser(description="Reckon tray (AppIndicator)")
    parser.add_argument("--state-root", default=default_state_root())
    parser.add_argument("--node", default="node")
    parser.add_argument("--companion", default=os.path.join(REPO, "core", "scripts", "reckon-companion.mjs"))
    parser.add_argument("--check", action="store_true", help="report whether the tray can run here, then exit")
    args = parser.parse_args()

    bindings = load_bindings()
    if args.check:
        print(json.dumps({"tray": "available" if bindings else "unavailable",
                          "reason": None if bindings else "the GObject AppIndicator bindings are not installed; use `reckon-companion serve open`"}))
        return 0 if bindings else 3
    if not bindings:
        sys.stderr.write("Reckon tray: the GObject AppIndicator bindings are not installed here; use `reckon-companion serve open` for the dashboard.\n")
        return 3
    Gtk, GLib, AppIndicator, Notify = bindings
    service = Service(args.state_root)
    # serve-pet: the icons show the service's own pet (chosen in the dashboard's Pet settings), drawn by the service and
    # kept in a private temporary folder; the bundled files are the fallback. The pet is checked at most every 30 s.
    pet_icons = {}
    pet_state = {"kind": "", "checked": 0.0, "dir": tempfile.mkdtemp(prefix="reckon-tray-")}

    def update_pet_icons():
        if time.time() - pet_state["checked"] < 30:
            return
        pet_state["checked"] = time.time()
        pet = service.call("GET", "/api/pet")
        kind = str(((pet or {}).get("prefs") or {}).get("kind") or "")
        if not kind or kind == pet_state["kind"]:
            return
        fresh = {}
        for state in ICONS:
            data = service.fetch(f"/api/pet/icon?state={state}&size=64")
            if not data or not data.startswith(b"\x89PNG"):
                return
            file = os.path.join(pet_state["dir"], f"pet-{len(kind)}-{abs(hash(kind)) % 100000}-{state}.png")
            with open(file, "wb") as f:
                f.write(data)
            fresh[state] = file
        pet_icons.clear()
        pet_icons.update(fresh)
        pet_state["kind"] = kind

    icon = lambda state: pet_icons.get(state) or os.path.join(PETS, ICONS[state] + ".png")  # noqa: E731
    ind =AppIndicator.Indicator.new("reckon-tray", icon("down"), AppIndicator.IndicatorCategory.APPLICATION_STATUS)
    ind.set_status(AppIndicator.IndicatorStatus.ACTIVE)
    seen_ended, seen_questions = set(), set()
    primed = [False]

    def open_dashboard(_item=None, target=""):
        link = service.dashboard_link(target)
        if link:
            subprocess.Popen(["xdg-open", link], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)  # noqa: S603,S607

    def notify(title, text, target):
        if Notify is None:
            return
        n = Notify.Notification.new(title, text[:200], icon("waiting"))
        try:
            n.add_action("open", "Open", lambda *_: open_dashboard(target=target))
        except Exception:  # noqa: BLE001 - some notification daemons have no actions
            pass
        n.show()

    menu = Gtk.Menu()
    open_item = Gtk.MenuItem(label="Open dashboard")
    open_item.connect("activate", open_dashboard)
    # serve-onboarding (D7): the self-check opens the dashboard's Health page.
    check_item = Gtk.MenuItem(label="Self-check")
    check_item.connect("activate", lambda _item: open_dashboard(target="#/health"))
    # The Agents page with the token form and the prompt that connects another agent (Claude Code, Codex, Qwen Code, ...).
    connect_item = Gtk.MenuItem(label="Connect an agent...")
    connect_item.connect("activate", lambda _item: open_dashboard(target="#/agents/connect"))
    jobs_item = Gtk.MenuItem(label="Running jobs")
    jobs_menu = Gtk.Menu()
    jobs_item.set_submenu(jobs_menu)
    pause_item = Gtk.MenuItem(label="Pause new tasks")
    service_item = Gtk.MenuItem(label="Start service")
    autostart_item = Gtk.CheckMenuItem(label="Start at login")
    desktop_item = Gtk.CheckMenuItem(label="Pet on the desktop")
    quit_item = Gtk.MenuItem(label="Quit tray")
    for item in (open_item, check_item, connect_item, jobs_item, pause_item, service_item, autostart_item, desktop_item, Gtk.SeparatorMenuItem(), quit_item):
        menu.append(item)

    def toggle_pause(_item):
        status = service.call("GET", "/api/status")
        if status:
            service.call("POST", "/api/resume" if status.get("paused") else "/api/pause")
        refresh()

    def toggle_service(_item):
        if service.call("GET", "/api/status"):
            service.call("POST", "/api/shutdown")
        else:
            subprocess.Popen([args.node, args.companion, "serve", *workspace_args()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)  # noqa: S603
        GLib.timeout_add(800, lambda: (refresh(), False)[1])

    # The workspaces the running service allows, remembered from its status, as repeated --workspace arguments.
    workspaces = []

    def workspace_args():
        return [part for ws in workspaces for part in ("--workspace", ws)]

    def autostart(action):
        extra = workspace_args() if action == "enable" else []
        try:
            out = subprocess.run([args.node, args.companion, "serve", "autostart", action, "--json", *extra], capture_output=True, text=True, timeout=30, check=False)  # noqa: S603
            return json.loads(out.stdout or "{}")
        except (OSError, ValueError, subprocess.SubprocessError):
            return {}

    syncing = [False]

    def toggle_autostart(item):
        if syncing[0]:
            return
        autostart("enable" if item.get_active() else "disable")

    pause_item.connect("activate", toggle_pause)
    service_item.connect("activate", toggle_service)
    autostart_item.connect("toggled", toggle_autostart)
    quit_item.connect("activate", lambda *_: Gtk.main_quit())

    def rebuild_jobs():
        for child in jobs_menu.get_children():
            jobs_menu.remove(child)
        listed = service.call("GET", "/api/jobs?limit=50") or {"jobs": []}
        running = [j for j in listed.get("jobs", []) if j.get("status") in ("running", "queued")]
        if not running:
            none = Gtk.MenuItem(label="(none)")
            none.set_sensitive(False)
            jobs_menu.append(none)
        for job in running:
            entry = Gtk.MenuItem(label=job.get("title") or job["id"])
            sub = Gtk.Menu()
            opener = Gtk.MenuItem(label="Open")
            opener.connect("activate", lambda _i, jid=job["id"]: open_dashboard(target="#/jobs/" + jid))
            sub.append(opener)
            if job.get("allowed"):
                cancel = Gtk.MenuItem(label="Cancel")
                cancel.connect("activate", lambda _i, jid=job["id"]: (service.call("POST", f"/api/jobs/{jid}/cancel"), refresh()))
                sub.append(cancel)
            entry.set_submenu(sub)
            jobs_menu.append(entry)
        jobs_menu.show_all()

    # -- the desktop pet (serve-pet) ---------------------------------------------------------------------------
    # The service's pet in a small undecorated window kept above the others, outside the browser, while Pet settings
    # (or this menu) has it on. The service draws each state as a strip of 8 frames with no half-transparent pixels;
    # the window is see-through where the pet is not (an RGBA visual, or a shape where there is no compositor).
    # Its place is kept in the service folder as desktop-pet.json; a click opens the dashboard at the pet's job.
    from gi.repository import Gdk, GdkPixbuf  # noqa: PLC0415 - with the GTK bindings loaded above
    desk = {"win": None, "area": None, "size": 0, "frames": [], "i": 0, "moving": False, "key": "", "down": [], "down_key": "", "job": "", "press": None,
            "state": None, "mood": "", "since": time.time(), "sleeping": False, "primed": False, "chat": None}
    sleep_minutes = 10
    place_file = os.path.join(service.dir, "desktop-pet.json")
    moving_moods = ("idle", "refining", "thinking", "working", "waiting")

    def strip_frames(query, size):
        data = service.fetch(f"/api/pet/strip?flat=1&size={size}&{query}")
        if not data or not data.startswith(b"\x89PNG"):
            return None
        loader = GdkPixbuf.PixbufLoader.new_with_type("png")
        loader.write(data)
        loader.close()
        pix = loader.get_pixbuf()
        return [pix.new_subpixbuf(i * size, 0, size, size) for i in range(pix.get_width() // size)]

    def save_place(*_args):
        if desk["win"] is None:
            return False
        x, y = desk["win"].get_position()
        try:
            with open(place_file, "w", encoding="utf-8") as f:
                json.dump({"x": x, "y": y}, f)
        except OSError:
            pass
        return False

    def draw(_widget, cr):
        cr.set_source_rgba(0, 0, 0, 0)
        cr.set_operator(1)  # CAIRO_OPERATOR_SOURCE: clear to transparent
        cr.paint()
        cr.set_operator(2)  # CAIRO_OPERATOR_OVER
        if desk["frames"]:
            Gdk.cairo_set_source_pixbuf(cr, desk["frames"][desk["i"] % len(desk["frames"])], 0, 0)
            cr.paint()
        return False

    def reshape():
        win = desk["win"]
        if win is None or not desk["frames"] or win.get_screen().is_composited():
            return
        surface = Gdk.cairo_surface_create_from_pixbuf(desk["frames"][desk["i"] % len(desk["frames"])], 1, None)
        win.shape_combine_region(Gdk.cairo_region_create_from_surface(surface))

    def play_sound(name):
        """One of the pet's three sounds, from the service, through paplay or aplay when either is installed."""
        player = shutil.which("paplay") or shutil.which("aplay")
        data = service.fetch(f"/api/pet/sound?name={name}")
        if not player or not data or not data.startswith(b"RIFF"):
            return
        file = os.path.join(pet_state["dir"], f"sound-{name}.wav")
        with open(file, "wb") as f:
            f.write(data)
        subprocess.Popen([player, file], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)  # noqa: S603

    def running_jobs():
        listed = service.call("GET", "/api/jobs?limit=50") or {"jobs": []}
        return [j for j in listed.get("jobs", []) if j.get("status") in ("running", "queued") and j.get("allowed")]

    def wake():
        desk["since"] = time.time()
        if desk["sleeping"]:
            desk["sleeping"] = False
            desk["key"] = ""
            update_desk(True)

    def cancel_run(job_id):
        dialog = Gtk.MessageDialog(message_type=Gtk.MessageType.QUESTION, buttons=Gtk.ButtonsType.YES_NO, text=f"Cancel the run {job_id}?")
        answer = dialog.run()
        dialog.destroy()
        if answer == Gtk.ResponseType.YES:
            service.call("POST", f"/api/jobs/{job_id}/cancel")
            notify("Reckon", "The run is cancelled.", "")

    def desk_menu(event):
        """The pet's menu: the same choices as the dashboard pet's."""
        st = desk["state"] or {}
        running = running_jobs()
        entries = [
            ("Quick Chat", lambda *_: quick_chat(), True),
            ("Open the job", lambda *_: open_dashboard(target="#/jobs/" + desk["job"]), bool(desk["job"])),
            ("Cancel the run", lambda *_: cancel_run(running[0]["id"]), bool(running)),
            ("Mark results as seen", lambda *_: (service.post_json("/api/pet/seen", {"all": True}), desk.update(key=""), update_desk(True)), int(st.get("unread") or 0) > 0),
            ("Turn sounds off" if st.get("sounds") else "Turn sounds on", lambda *_: (service.post_json("/api/pet", {"desktopSounds": not st.get("sounds")}), update_desk(True)), True),
            ("Pet settings", lambda *_: open_dashboard(target="#/pet"), True),
            ("Move the pet to the browser", lambda *_: (service.post_json("/api/pet", {"desktop": False}), close_desk()), True),
            ("Tuck the pet away", lambda *_: (service.post_json("/api/pet", {"shown": False}), close_desk(), notify("Reckon", "The pet is tucked away. Bring it back in Pet settings.", "#/pet")), True),
        ]
        menu_d = Gtk.Menu()
        for label, fn, enabled in entries:
            entry = Gtk.MenuItem(label=label)
            entry.set_sensitive(enabled)
            entry.connect("activate", fn)
            menu_d.append(entry)
        menu_d.show_all()
        menu_d.popup_at_pointer(event)

    # -- drops on the desktop pet: files (folders two levels deep) are read here and uploaded; nothing starts ---------
    drop_skip = {".git", ".hg", ".svn", "node_modules", ".reckon", "vendor", "dist", "build", "out", "target", ".venv", "venv",
                 "__pycache__", ".next", ".cache", "coverage", ".idea", ".vscode", ".gradle"}

    def collect_drop(full, name, depth, files, skipped):
        if len(files) >= 40:
            return
        if os.path.isdir(full):
            if os.path.basename(full) in drop_skip:
                skipped.append({"path": name, "reason": "a folder that is never read"})
                return
            if depth >= 2:
                skipped.append({"path": name, "reason": "deeper than two folders"})
                return
            try:
                children = sorted(os.listdir(full))
            except OSError:
                return
            for child in children:
                collect_drop(os.path.join(full, child), f"{name}/{child}", depth + 1, files, skipped)
            return
        try:
            if os.path.getsize(full) > 8 * 1024 * 1024:
                skipped.append({"path": name, "reason": "larger than 8 MB"})
                return
            with open(full, "rb") as f:
                files.append({"path": name, "data": base64.b64encode(f.read()).decode("ascii")})
        except OSError:
            skipped.append({"path": name, "reason": "unreadable"})

    def on_drop(_widget, _ctx, _x, _y, data, _info, _time):
        paths = []
        for uri in data.get_uris() or []:
            if uri.startswith("file://"):
                paths.append(urllib.parse.unquote(urllib.parse.urlparse(uri).path))
        send_drop(paths)

    # -- Quick Chat on the desktop (serve-pet-chat-v2) ------------------------------------------------------------
    # A compact dark panel anchored to the pet. One header everywhere (a move handle, Back, the title, Close); the
    # service calls run on a worker thread with their steps and Cancel, so the panel never freezes; the questions come
    # one at a time; nothing starts before Start task on the card, which says in plain words what may change.
    chat_css = Gtk.CssProvider()
    chat_css.load_from_data(b"""
        window.reckon-chat { background: transparent; }
        .reckon-panel { background: #191918; color: #ececea; border: 1px solid #4a4a46; border-radius: 16px; font-size: 14px; }
        .reckon-panel label { color: #ececea; }
        .reckon-panel .muted { color: #a3a39c; font-size: 12px; }
        .reckon-panel .soft { color: #d6d6d1; }
        .reckon-panel .title { font-weight: 600; font-size: 13px; }
        .reckon-panel .head { font-weight: 600; font-size: 16px; }
        .reckon-panel .mono { font-family: monospace; font-size: 12px; color: #d6d6d1; }
        .reckon-panel .adds { color: #5cc08a; font-weight: 600; font-size: 12px; }
        .reckon-panel .changes { color: #f2b878; font-weight: 600; font-size: 12px; }
        .reckon-panel .keeps { color: #a3a39c; font-weight: 600; font-size: 12px; }
        .reckon-panel .surface { background: #222221; border: 1px solid #4a4a46; border-radius: 12px; padding: 10px 12px; }
        .reckon-panel .alert { background: #34221e; border: 1px solid #a0584a; border-radius: 12px; padding: 10px 12px; }
        .reckon-panel .alert .soft { color: #e4c2ba; }
        .reckon-panel .field { background: #222221; border: 1px solid #74746e; border-radius: 14px; padding: 4px 6px 4px 12px; }
        .reckon-panel .bar { background: #4a4a46; border-radius: 999px; min-height: 3px; }
        .reckon-panel .bar.on { background: #7c9ef0; }
        .reckon-panel button { background: #2e2e2b; color: #ececea; border: 1px solid #74746e; border-radius: 10px; padding: 0 12px; min-height: 32px; box-shadow: none; text-shadow: none; }
        .reckon-panel button:hover { background: #3a3a36; }
        .reckon-panel button:focus { outline: 2px solid #9cb8ff; outline-offset: 2px; }
        .reckon-panel button.primary { background: #ececea; color: #161615; border-color: #ececea; font-weight: 600; }
        .reckon-panel button.primary label { color: #161615; }
        .reckon-panel button.tertiary, .reckon-panel button.icon, .reckon-panel button.row { background: transparent; border-color: transparent; }
        .reckon-panel button.tertiary:hover, .reckon-panel button.icon:hover, .reckon-panel button.row:hover { background: #2e2e2b; }
        .reckon-panel button.icon.primary { background: #ececea; color: #161615; }
        .reckon-panel button.icon { min-width: 28px; min-height: 28px; padding: 0; border-radius: 8px; }
        .reckon-panel button.link { background: transparent; border-color: transparent; padding: 0 4px; min-height: 24px; }
        .reckon-panel button.link label { color: #9cb8ff; font-size: 12px; }
        .reckon-panel button.option { background: #222221; border-radius: 12px; padding: 8px 10px; }
        .reckon-panel button.option.selected { background: #212634; border: 2px solid #7c9ef0; }
        .reckon-panel button.row.needs { background: #30271c; }
        .reckon-panel textview, .reckon-panel textview text, .reckon-panel entry { background: transparent; color: #ececea; border: 0; box-shadow: none; }
        .reckon-panel checkbutton label { color: #ececea; }
    """)
    Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), chat_css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    chat = {"win": None, "box": None, "state": None, "drag": None, "free": None, "gen": 0}
    width = 344

    def css(widget, *classes):
        for name in classes:
            if name:
                widget.get_style_context().add_class(name)
        return widget

    def chat_label(text, style=None, wrap=46):
        lab = Gtk.Label(label=str(text), xalign=0)
        lab.set_line_wrap(True)
        lab.set_max_width_chars(wrap)
        return css(lab, style)

    def chat_button(text, fn, kind="secondary"):
        b = Gtk.Button(label=str(text))
        child = b.get_child()
        if isinstance(child, Gtk.Label):
            child.set_line_wrap(True)
            if kind in ("option", "row"):
                child.set_xalign(0)
                child.set_max_width_chars(44)
        css(b, kind)
        b.connect("clicked", lambda *_: fn())
        return b

    def chat_icon(name, tip, fn):
        b = Gtk.Button.new_from_icon_name(name, Gtk.IconSize.MENU)
        b.set_tooltip_text(tip)
        b.get_accessible().set_name(tip)
        css(b, "icon")
        b.connect("clicked", lambda *_: fn())
        return b

    def chat_text(text="", lines=2):
        view = Gtk.TextView()
        view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        view.set_size_request(width - 90, 20 * lines)
        view.get_buffer().set_text(text)
        return view

    def text_of(view):
        buf = view.get_buffer()
        return buf.get_text(buf.get_start_iter(), buf.get_end_iter(), False)

    def composer(placeholder, text, lines, send_tip, on_send, attach=False):
        """A text field in a rounded frame with optional attach and send buttons; (frame, view)."""
        frame = css(Gtk.Box(spacing=4), "field")
        view = chat_text(text, lines)
        view.get_accessible().set_name(placeholder)
        view.set_tooltip_text(placeholder)
        frame.pack_start(view, True, True, 0)
        if attach:
            frame.pack_start(chat_icon("mail-attachment-symbolic", "Attach files", pick_files), False, False, 0)
        if send_tip:
            send = chat_icon("go-up-symbolic", send_tip, on_send)
            css(send, "primary")
            frame.pack_start(send, False, False, 0)
        return frame, view

    def pick_files():
        dialog = Gtk.FileChooserDialog(title="Files for Reckon", action=Gtk.FileChooserAction.OPEN)
        dialog.add_buttons("Cancel", Gtk.ResponseType.CANCEL, "Attach", Gtk.ResponseType.OK)
        dialog.set_select_multiple(True)
        files = dialog.get_filenames() if dialog.run() == Gtk.ResponseType.OK else []
        dialog.destroy()
        if files:
            send_drop(files)

    def chat_name(text, n=42):
        one = " ".join(str(text or "").split())
        return one if len(one) <= n else one[: n - 3] + "..."

    def close_chat(force=False):
        if chat["win"] is None:
            return
        c = chat["state"]
        if not force and c and c.get("job"):
            chat["win"].hide()  # the call keeps running; the result comes back to the panel and a bubble says so
            return
        chat["gen"] += 1
        chat["win"].destroy()

    def place_chat():
        win = chat["win"]
        if win is None:
            return False
        w, h = win.get_size()
        display = Gdk.Display.get_default()
        if desk["win"] is not None:
            px, py = desk["win"].get_position()
            size = desk["size"]
            mon = display.get_monitor_at_point(px + size // 2, py + size // 2)
            work = mon.get_workarea()
            x = px if px + size // 2 < work.x + work.width // 2 else px + size - w
            y = py - h - 8 if py - h - 8 >= work.y else (py + size + 8 if py + size + 8 + h <= work.y + work.height else work.y + work.height - h)
        elif chat["free"]:
            x, y = chat["free"]
            work = display.get_monitor_at_point(x, y).get_workarea()
        else:
            work = (display.get_primary_monitor() or display.get_monitor(0)).get_workarea()
            x, y = work.x + work.width - w - 16, work.y + work.height - h - 16
        win.move(max(work.x, min(work.x + work.width - w, x)), max(work.y, min(work.y + work.height - h, y)))
        return False

    # Dragging the handle moves the pet and the panel together (or the panel alone when there is no desktop pet).
    def drag_press(_w, event):
        if event.button != 1:
            return False
        base = desk["win"].get_position() if desk["win"] is not None else chat["win"].get_position()
        chat["drag"] = (event.x_root, event.y_root, base[0], base[1])
        return True

    def drag_motion(_w, event):
        d = chat["drag"]
        if not d:
            return False
        x, y = int(d[2] + event.x_root - d[0]), int(d[3] + event.y_root - d[1])
        if desk["win"] is not None:
            desk["win"].move(x, y)
        else:
            chat["free"] = (x, y)
        GLib.idle_add(place_chat)
        return True

    def drag_release(_w, _event):
        if chat["drag"]:
            chat["drag"] = None
            if desk["win"] is not None:
                GLib.timeout_add(300, save_place)
        return True

    # -- background calls -----------------------------------------------------------------------------------------
    def start_job(path, body, timeout, done, busy):
        c = chat["state"]
        chat["gen"] += 1
        gen = chat["gen"]
        c.update(job={"started": time.time(), "gen": gen}, busy=busy, step="busy")

        def work():
            result = service.post_result(path, body, timeout=timeout)
            GLib.idle_add(finish_job, gen, done, result)
        threading.Thread(target=work, daemon=True).start()
        draw_chat()

    def stop_job():
        c = chat["state"]
        if c and c.get("job"):
            chat["gen"] += 1  # the worker's answer is ignored when it comes
            c["job"] = None

    def finish_job(gen, done, result):
        c = chat["state"]
        if c is None or gen != chat["gen"] or not c.get("job"):
            return False
        c["job"] = None
        ok, data, error = result
        if not ok:
            c.update(refine={"status": "error", "reason": error}, step="error")
        elif done == "drop":
            c.update(drop=data, step="actions")
        elif done == "refine":
            c["refine"] = data
            if data.get("status") == "questions" and data.get("questions"):
                c.update(step="question", qi=0, qlist=data["questions"], answers={q["id"]: q.get("suggested") or "" for q in data["questions"]})
            elif data.get("status") == "ready":
                c.update(step="card", full=False)
            else:
                c["step"] = "error"
        elif done == "start":
            title = c.get("started_title") or "the task"
            desk["since"] = time.time()
            close_chat(True)
            show_started(title, str(data.get("taskId") or ""))
            return False
        if chat["win"] is not None and not chat["win"].get_visible():
            show_bubble({"card": "The task card is ready: click the pet", "question": "Reckon has a question: click the pet",
                         "actions": "The files are read: click the pet", "error": "Reckon could not prepare the task"}.get(c["step"], ""))
        draw_chat()
        return False

    def tick_elapsed():
        c = chat["state"]
        if c and c.get("job") and c.get("elapsed") is not None:
            c["elapsed"].set_text(f"{int(time.time() - c['job']['started'])} s")
        return True
    GLib.timeout_add(500, tick_elapsed)

    # -- the flows ------------------------------------------------------------------------------------------------
    def refine_round(text):
        c = chat["state"]
        text = (text or "").strip()
        if not text:
            return
        c.update(draft=text, refine=None, qi=0, qlist=[], answers={}, folds={})
        body = {"text": text, "workspace": c["workspace"]}
        steps = [("Read your task", "done"), ("Reckon looks at the project and asks what it needs to know", "now"), ("Questions or the task card", "todo")]
        if c["drop"]:
            body["dropId"] = c["drop"].get("dropId")
            steps[0] = (f"Read your task and {len(c['drop'].get('files') or [])} dropped file(s)", "done")
        start_job("/api/refine", body, 300, "refine", {"title": "Preparing the task", "steps": steps, "back": "home"})

    def submit_answers():
        c = chat["state"]
        answers = []
        for q in c["refine"].get("questions") or []:
            a = (c["answers"].get(q["id"]) or "").strip() or q.get("suggested") or "No preference: decide what is reasonable"
            answers.append({"id": q["id"], "question": q["question"], "answer": a})
        body = {"text": c["draft"], "workspace": c["workspace"], "answers": answers}
        if c["drop"]:
            body["dropId"] = c["drop"].get("dropId")
        start_job("/api/refine", body, 300, "refine", {"title": "Writing the task card", "back": "question",
                                                      "steps": [(f"Got your {len(answers)} answer(s)", "done"), ("Reckon writes the card: what changes and how it is checked", "now"), ("The card, for you to read", "todo")]})

    def start_task(own):
        c = chat["state"]
        body = {"workspace": c["workspace"]}
        if own:
            text = (c.get("own_text") or "").strip()
            if not text:
                return
            body.update(text=text, card={"text": text, "write": bool(c.get("own_write")), "until": c.get("own_until") or ""})
            c["started_title"] = chat_name(text, 60)
        else:
            rf = c["refine"]
            body["text"] = rf.get("text")
            body["card"] = {k: rf.get(k) for k in ("text", "write", "until", "method", "forbidden", "contract")}
            c["started_title"] = (rf.get("summary") or {}).get("title") or chat_name(rf.get("text"), 60)
        if c["drop"]:
            body["dropId"] = c["drop"].get("dropId")
        start_job("/api/tasks", body, 30, "start", {"title": "Starting the task", "steps": [("Sending the card to the service", "now")], "back": c["step"]})

    def send_drop(paths):
        files, skipped = [], []
        for full in paths:
            collect_drop(full, os.path.basename(full.rstrip("/")) or full, 0, files, skipped)
        if not files:
            show_bubble("Nothing in the drop can be read")
            return
        if chat["win"] is None or chat["state"] is None or chat["state"].get("job"):
            quick_chat(fresh=True)
        c = chat["state"]
        if c is None:
            return
        if not chat["win"].get_visible():
            chat["win"].show()
        c.update(drop=None, local_skipped=skipped)
        images = sum(1 for f in files if f["path"].lower().endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp")))
        texts = len(files) - images
        steps = [(f"Sent {len(files)} file(s)" + (f", left out {len(skipped)}" if skipped else ""), "done"),
                 (f"Reckon reads {texts} text file(s) and describes {images} image(s)" if images else f"Reckon reads {texts} file(s)", "now"),
                 ("Suggestions: what to do with them", "todo")]
        start_job("/api/drop", {"files": files}, 240, "drop", {"title": "Reading the drop", "steps": steps, "back": "home", "files": [f["path"] for f in files]})

    def steer(job_id, text, done):
        if not (text or "").strip():
            return
        ok, _data, error = service.post_result(f"/api/jobs/{job_id}/steer", {"text": text.strip()})
        if not ok:
            chat["state"]["notice"] = error
            draw_chat()
            return
        desk["since"] = time.time()
        close_chat(True)
        show_bubble(done)

    def open_own(text):
        c = chat["state"]
        rf = c.get("refine") or {}
        c.update(own_text=text or c["draft"], own_write=rf.get("write") if rf.get("write") is not None else True, own_until=rf.get("until") or "", step="own")
        draw_chat()

    def go(step, **extra):
        chat["state"].update(step=step, **extra)
        draw_chat()

    def back():
        c = chat["state"]
        step = c["step"]
        if step == "busy":
            stop_job()
            target = (c.get("busy") or {}).get("back") or "home"
            c["step"] = "home" if target == "question" and not (c.get("refine") or {}).get("questions") else target
        elif step == "question":
            if c["qi"] > 0:
                c["qi"] -= 1
            else:
                c["step"] = "actions" if c["drop"] else "home"
        elif step == "own":
            c["step"] = "card" if (c.get("refine") or {}).get("status") == "ready" else "home"
        elif step == "card" and c.get("qlist"):
            c.update(refine={"status": "questions", "questions": c["qlist"]}, qi=len(c["qlist"]) - 1, step="question")
        elif step in ("card", "error"):
            c["step"] = "actions" if c["drop"] else "home"
        elif step == "home":
            close_chat()
            return
        else:
            c["step"] = "home"
        draw_chat()

    def next_question():
        c = chat["state"]
        if c["qi"] < len(c["refine"].get("questions") or []) - 1:
            c["qi"] += 1
            draw_chat()
        else:
            submit_answers()

    # -- drawing ----------------------------------------------------------------------------------------------------
    def header(title, sub="", with_back=True, extra=None):
        row = Gtk.Box(spacing=4)
        grip = Gtk.EventBox()
        grip.add(Gtk.Image.new_from_icon_name("open-menu-symbolic", Gtk.IconSize.MENU))
        grip.set_tooltip_text("Drag to move")
        grip.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK | Gdk.EventMask.POINTER_MOTION_MASK)
        grip.connect("button-press-event", drag_press)
        grip.connect("motion-notify-event", drag_motion)
        grip.connect("button-release-event", drag_release)
        grip.connect("realize", lambda w: w.get_window().set_cursor(Gdk.Cursor.new_from_name(Gdk.Display.get_default(), "move")))
        row.pack_start(grip, False, False, 0)
        if with_back:
            row.pack_start(chat_icon("go-previous-symbolic", "Back (Esc)", back), False, False, 0)
        titles = Gtk.EventBox()
        tbox = Gtk.Box(spacing=6)
        tbox.pack_start(chat_label(chat_name(title, 34), "title"), False, False, 0)
        if sub:
            tbox.pack_start(chat_label(sub, "muted"), False, False, 0)
        titles.add(tbox)
        titles.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK | Gdk.EventMask.POINTER_MOTION_MASK)
        titles.connect("button-press-event", drag_press)
        titles.connect("motion-notify-event", drag_motion)
        titles.connect("button-release-event", drag_release)
        row.pack_start(titles, True, True, 0)
        if extra is not None:
            row.pack_start(extra, False, False, 0)
        row.pack_start(chat_icon("window-close-symbolic", "Close Quick Chat (Esc)", close_chat), False, False, 0)
        return row

    def surface(kind="surface"):
        return css(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6), kind)

    def actions(left, right=None):
        row = Gtk.Box(spacing=6)
        for w in left:
            if w is not None:
                row.pack_start(w, False, False, 0)
        if right is not None:
            row.pack_end(right, False, False, 0)
        return row

    def step_row(text, state):
        row = Gtk.Box(spacing=8)
        if state == "now":
            sp = Gtk.Spinner()
            if Gtk.Settings.get_default().get_property("gtk-enable-animations"):
                sp.start()
            row.pack_start(sp, False, False, 0)
        else:
            row.pack_start(Gtk.Image.new_from_icon_name("object-select-symbolic" if state == "done" else "radio-symbolic", Gtk.IconSize.MENU), False, False, 0)
        lab = chat_label(text, "muted" if state == "todo" else None, 40)
        lab.get_accessible().set_name({"done": "Done: ", "now": "Now: ", "todo": "Next: "}[state] + text)
        row.pack_start(lab, True, True, 0)
        return row

    def draw_chat():
        c = chat["state"]
        box = chat["box"]
        if c is None or box is None:
            return
        for child in box.get_children():
            child.destroy()
        c.update(options=[], focus=None, elapsed=None, other=None)
        add = lambda w: box.pack_start(w, False, False, 0)  # noqa: E731
        {"busy": draw_busy, "actions": draw_actions, "question": draw_question, "card": draw_card, "own": draw_own,
         "error": draw_error, "answer": draw_answer, "steer": draw_steer}.get(c["step"], draw_home)(c, add)
        if c.get("notice"):
            add(chat_label(c["notice"], "changes"))
            c["notice"] = ""
        box.show_all()
        if c.get("other") is not None and not c.get("other_open"):
            c["other"].hide()
        chat["win"].resize(1, 1)
        GLib.idle_add(place_chat)
        if c.get("focus") is not None:
            c["focus"].grab_focus()

    def draw_home(c, add):
        extra = None
        if c["workspaces"]:
            name = os.path.basename(c["workspace"].rstrip("/")) or c["workspace"]
            extra = chat_button(f"Project: {name}", lambda: None, "tertiary")
            extra.set_tooltip_text(c["workspace"])
            if len(c["workspaces"]) > 1:
                def pick_project(button=extra):
                    menu_w = Gtk.Menu()
                    for w in c["workspaces"]:
                        item = Gtk.MenuItem(label=w)
                        item.connect("activate", lambda _i, w=w: go("home", workspace=w))
                        menu_w.append(item)
                    menu_w.show_all()
                    menu_w.popup_at_widget(button, Gdk.Gravity.SOUTH_WEST, Gdk.Gravity.NORTH_WEST, None)
                extra.connect("clicked", lambda *_: pick_project())
        add(header("Reckon", with_back=False, extra=extra))
        st = desk["state"] or {}
        ready = int(st.get("unread") or 0)
        needs = len(c["questions"])
        if needs or c["running"] or ready:
            add(chat_label("Activity" + (f" - {needs} need{'s' if needs == 1 else ''} you" if needs else ""), "muted"))
            rows = 0
            for q in c["questions"][:4]:
                b = chat_button(chat_name(q.get("brief") or q.get("title"), 44) + "\nNeeds your answer: " + chat_name(q.get("question"), 40),
                                lambda q=q: go("answer", target=q, pick=q.get("suggested") or ""), "row")
                add(css(b, "needs"))
                rows += 1
            for j in c["running"][: max(0, 4 - rows)]:
                add(chat_button(chat_name(j.get("title") or j.get("id"), 44) + "\nRunning - open to send a note or stop it", lambda j=j: go("steer", target=j), "row"))
                rows += 1
            if ready and rows < 4:
                add(chat_button("Ready to review\n" + (chat_name(st.get("label"), 90) if st.get("label") else f"{ready} result(s) you have not looked at"),
                                lambda: (open_dashboard(target="#/jobs/" + desk["job"] if desk["job"] else "#/jobs"), close_chat(True)), "row"))
            add(chat_button("Show all jobs", lambda: (open_dashboard(target="#/jobs"), close_chat(True)), "link"))
        if not c["workspaces"]:
            add(chat_label("No project is allowed yet. Add one on the dashboard's Setup page.", "soft"))
            add(actions([], chat_button("Open Setup", lambda: (open_dashboard(target="#/setup"), close_chat(True)), "primary")))
            return
        add(chat_label("New task", "title"))
        frame, view = composer("Ask Reckon to do something...", c["draft"], 3, "Prepare the task (Enter)", lambda: refine_round(text_of(view)), attach=True)
        view.get_buffer().connect("changed", lambda b: c.__setitem__("draft", b.get_text(b.get_start_iter(), b.get_end_iter(), False)))

        def keys(w, e):
            if e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter):
                if e.state & Gdk.ModifierType.CONTROL_MASK:
                    open_own(text_of(w))
                    return True
                if not e.state & Gdk.ModifierType.SHIFT_MASK:
                    refine_round(text_of(w))
                    return True
            return False
        view.connect("key-press-event", keys)
        add(frame)
        add(chat_label("Enter: questions, then a card - Ctrl+Enter: write the card yourself - Shift+Enter: new line - drop files on the pet", "muted"))
        c["focus"] = view

    def draw_busy(c, add):
        b = c["busy"]
        add(header(b["title"]))
        if b.get("files"):
            add(chat_label(", ".join(b["files"][:6]), "mono"))
        s = surface()
        for text, state in b["steps"]:
            s.pack_start(step_row(text, state), False, False, 0)
        foot = Gtk.Box(spacing=4)
        el = chat_label("0 s", "muted")
        foot.pack_start(el, False, False, 0)
        foot.pack_start(chat_label("- usually under a minute; close the panel and the pet keeps waiting", "muted", 40), False, False, 0)
        s.pack_start(foot, False, False, 0)
        add(s)
        c["elapsed"] = el
        cancel = chat_button("Cancel", back)
        add(actions([cancel]))
        c["focus"] = cancel

    def drop_role(p):
        p = p.lower()
        if p.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp")):
            return "Picture"
        if p.endswith((".md", ".txt", ".rst", ".adoc", ".doc", ".docx", ".pdf")):
            return "Text"
        return "Code"

    def draw_actions(c, add):
        d = c["drop"] or {}
        add(header("What should I do with these files?"))
        s = surface()
        groups = {}
        for f in d.get("files") or []:
            groups.setdefault(drop_role(str(f.get("path"))), []).append(str(f.get("path")))
        for role, items in groups.items():
            s.pack_start(chat_label(f"{role}: " + ", ".join(items[:4]) + (f" and {len(items) - 4} more" if len(items) > 4 else ""), "soft", 40), False, False, 0)
        left = list(c.get("local_skipped") or []) + list(d.get("skipped") or [])
        if left:
            s.pack_start(chat_label("Not read: " + "; ".join(f"{x.get('path')} ({x.get('reason')})" for x in left[:4]), "muted", 40), False, False, 0)
        add(s)
        for i, sg in enumerate((d.get("suggestions") or [])[:5], 1):
            sub = ", ".join((sg.get("paths") or [])[:3])
            b = chat_button(f"{i}    {sg.get('title')}" + (f"\n      {sub}" if sub else ""), lambda p=str(sg.get("prompt") or ""): refine_round(p), "option")
            add(b)
            c["options"].append(b)
        if d.get("fallback") and d.get("reason"):
            add(chat_label(f"The model gave no suggestions ({d['reason']}); these are the usual ones.", "muted"))
        frame, view = composer("Or say what to do with them...", "", 1, "Continue (Enter)", lambda: refine_round(text_of(view)))
        view.connect("key-press-event", lambda w, e: (refine_round(text_of(w)), True)[1] if e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and not e.state & Gdk.ModifierType.SHIFT_MASK else False)
        add(frame)
        add(chat_label(f"Press 1-{len(c['options'])} or type. Nothing changes yet.", "muted"))
        c["focus"] = c["options"][0] if c["options"] else view

    def select_option(button):
        c = chat["state"]
        for o in c["options"]:
            ctx = o.get_style_context()
            (ctx.add_class if o is button else ctx.remove_class)("selected")
        value = getattr(button, "reckon_value", "")
        if c["step"] == "question":
            q = c["refine"]["questions"][c["qi"]]
            if value:
                c["answers"][q["id"]] = value
                c["other_open"] = False
                c["other"].hide()
            else:
                c["other_open"] = True
                c["other"].show_all()
                c["other_view"].grab_focus()
                c["answers"][q["id"]] = text_of(c["other_view"])
            chat["win"].resize(1, 1)
            GLib.idle_add(place_chat)
        elif c["step"] == "answer":
            c["pick"] = value

    def option_list(c, add, listed, current, suggested):
        for i, o in enumerate(listed, 1):
            b = chat_button(f"{i}    {o}" + ("    (suggested)" if o == suggested else ""), lambda: None, "option")
            b.reckon_value = o
            if o == current:
                css(b, "selected")
            b.connect("clicked", lambda w: select_option(w))
            add(b)
            c["options"].append(b)

    def draw_question(c, add):
        qs = c["refine"].get("questions") or []
        q = qs[c["qi"]]
        n = len(qs)
        add(header(c["draft"], f"Question {c['qi'] + 1} of {n}"))
        bar = Gtk.Box(spacing=3, homogeneous=True)
        for k in range(n):
            bar.pack_start(css(Gtk.Box(), "bar", "on" if k <= c["qi"] else None), True, True, 0)
        add(bar)
        add(chat_label(q.get("question"), "head"))
        if q.get("why"):
            add(chat_label(q["why"], "muted"))
        listed = ([q["suggested"]] if q.get("suggested") else []) + [o for o in (q.get("options") or []) if o and o != q.get("suggested")]
        current = c["answers"].get(q["id"]) or ""
        option_list(c, add, listed, current, q.get("suggested"))
        own = bool(current) and current not in listed
        other = chat_button(f"{len(listed) + 1}    Something else", lambda: None, "option")
        other.reckon_value = ""
        if own:
            css(other, "selected")
        other.connect("clicked", lambda w: select_option(w))
        add(other)
        c["options"].append(other)
        frame, view = composer("Type your answer", current if own else "", 1, "", None)
        view.get_buffer().connect("changed", lambda b, qid=q["id"]: c["answers"].__setitem__(qid, b.get_text(b.get_start_iter(), b.get_end_iter(), False)))
        view.connect("key-press-event", lambda _w, e: (next_question(), True)[1] if e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) else False)
        add(frame)
        c.update(other=frame, other_view=view, other_open=own or not listed)
        use = chat_button("Use the suggestion", lambda: (c["answers"].__setitem__(q["id"], q.get("suggested") or ""), next_question()), "tertiary")
        use.set_sensitive(bool(q.get("suggested")))
        last = c["qi"] >= n - 1
        skip = None if last else chat_button("Skip the rest", submit_answers, "tertiary")
        if skip is not None:
            skip.set_tooltip_text("Take the suggestion (or let Reckon decide) for this and every later question")
        add(actions([use, skip], chat_button("Write the card  Enter" if last else "Next  Enter", next_question, "primary")))
        add(chat_label(f"Keys 1-{len(c['options'])} pick an answer; Esc goes back. An unanswered question takes the suggestion.", "muted"))
        selected = [o for o in c["options"] if o.get_style_context().has_class("selected")]
        c["focus"] = view if own else (selected[0] if selected else (c["options"][0] if c["options"] else None))

    def path_row(box, verb, cls, path, note=""):
        row = Gtk.Box(spacing=8)
        v = chat_label(verb, cls)
        v.set_size_request(92, -1)
        row.pack_start(v, False, False, 0)
        row.pack_start(chat_label(path + (f"  - {note}" if note else ""), "mono", 34), True, True, 0)
        box.pack_start(row, False, False, 0)

    def fold(c, box, key, label, default_open, fill):
        """A part of the card that folds; the choice is kept for this card."""
        folds = c.setdefault("folds", {})
        exp = Gtk.Expander(label=label)
        exp.set_expanded(folds.get(key, default_open))
        exp.connect("notify::expanded", lambda e, _p: folds.__setitem__(key, e.get_expanded()))
        inner = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        fill(inner)
        exp.add(inner)
        box.pack_start(exp, False, False, 0)

    def draw_card(c, add):
        rf = c["refine"]
        summary = rf.get("summary") or {}
        add(header("Ready to start"))
        s = surface()
        s.pack_start(chat_label(summary.get("title") or (rf.get("text") or "").split("\n")[0], "head", 40), False, False, 0)
        check = rf.get("until") or ((summary.get("checks") or [""])[0])
        where = f"Works directly in {os.path.basename(c['workspace'].rstrip('/'))}; only the files below are its to change." if rf.get("write") else "Changes no files."
        s.pack_start(chat_label(where + (f" Checks with: {check}" if check else ""), "soft", 40), False, False, 0)
        changes = summary.get("changes") or []
        keeps = list(dict.fromkeys((rf.get("forbidden") or []) + (summary.get("keeps") or [])))

        def fill_changes(box):
            if not rf.get("write"):
                path_row(box, "Nothing", "adds", "read only", "the task reads and answers; it changes no files")
                return
            for ch in changes:
                path_row(box, "Adds" if ch.get("create") else "May change", "adds" if ch.get("create") else "changes", ch.get("path"))
            if not changes:
                path_row(box, "May change", "changes", "files in the project", "the card names none; see the full card")
            for k in keeps:
                path_row(box, "Leaves alone", "keeps", k)
        fold(c, s, "changes", f"What will change ({len(changes) + len(keeps) if rf.get('write') else 1})", True, fill_changes)
        steps = summary.get("steps") or []
        if steps:
            fold(c, s, "steps", f"Steps ({len(steps)})", len(steps) <= 3, lambda box: [box.pack_start(chat_label("\u2022  " + x, "soft", 40), False, False, 0) for x in steps])
        assume = [x for x in (rf.get("assumptions") or []) if x]
        if assume:
            fold(c, s, "assumes", f"Reckon assumes ({len(assume)})", False, lambda box: [box.pack_start(chat_label("\u2022  " + x, "soft", 40), False, False, 0) for x in assume])

        def fill_full(box):
            full = chat_text(rf.get("text") or "", 10)
            full.set_editable(False)
            css(full, "mono")
            sw = Gtk.ScrolledWindow()
            sw.set_size_request(width - 48, 220)
            sw.add(full)
            box.pack_start(sw, False, False, 0)
        fold(c, s, "full", "The full card", False, fill_full)
        # A long card scrolls in its own frame so that Edit and Start task stay in view.
        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        scroll.set_propagate_natural_height(True)
        mon = Gdk.Display.get_default().get_primary_monitor() or Gdk.Display.get_default().get_monitor(0)
        scroll.set_max_content_height(int(mon.get_workarea().height * 0.45))
        scroll.add(s)
        add(scroll)
        add(chat_label("Nothing runs until you press Start task.", "soft"))
        start = chat_button("Start task  Ctrl+Enter", lambda: start_task(False), "primary")
        add(actions([chat_button("Edit", lambda: open_own(rf.get("text") or ""))], start))
        c["focus"] = start

    def draw_own(c, add):
        add(header("Your task card"))
        add(chat_label("Write what Reckon should do and when it is done. This card is what runs.", "soft"))
        frame, view = composer("What to do, which files, how to tell it is done...", c.get("own_text") or "", 8, "", None)
        view.get_buffer().connect("changed", lambda b: c.__setitem__("own_text", b.get_text(b.get_start_iter(), b.get_end_iter(), False)))
        add(frame)
        write = Gtk.CheckButton(label=f"It may change files in {os.path.basename(c['workspace'].rstrip('/'))}")
        write.set_active(bool(c.get("own_write")))
        write.connect("toggled", lambda w: c.__setitem__("own_write", w.get_active()))
        add(write)
        add(chat_label("Check command (optional), e.g. npm test", "muted"))
        until = Gtk.Entry()
        until.set_text(c.get("own_until") or "")
        until.connect("changed", lambda e: c.__setitem__("own_until", e.get_text()))
        ufield = css(Gtk.Box(), "field")
        ufield.pack_start(until, True, True, 0)
        add(ufield)
        add(chat_label("Nothing runs until you press Start task.", "soft"))
        add(actions([chat_button("Back", back)], chat_button("Start task  Ctrl+Enter", lambda: start_task(True), "primary")))
        c["focus"] = view

    def draw_error(c, add):
        reason = str((c.get("refine") or {}).get("reason") or "")
        no_key = any(k in reason.lower() for k in ("api key", "api_key", "no-api-key", "unauthori", "401"))
        add(header(c["draft"] or "Reckon"))
        s = surface("alert")
        s.pack_start(chat_label("Reckon is not connected to its model" if no_key else "Reckon could not prepare the task", "title", 40), False, False, 0)
        s.pack_start(chat_label("It needs a DeepSeek API key to ask questions and write the card. Your task and files are kept." if no_key else reason, "soft", 40), False, False, 0)
        add(s)
        row = []
        if no_key:
            row.append(chat_button("Set up the key", lambda: (open_dashboard(target="#/setup"), close_chat()), "primary"))
        if c["draft"]:
            row.append(chat_button("Try again", lambda: refine_round(c["draft"]), "secondary" if no_key else "primary"))
            row.append(chat_button("Write the card myself", lambda: open_own(c["draft"]), "tertiary"))
        add(actions(row))
        add(chat_label("A task never starts without a card you have read.", "muted"))
        c["focus"] = row[0] if row else None

    def send_answer():
        c = chat["state"]
        text = text_of(c["answer_view"]).strip() or c.get("pick") or ""
        if not text:
            c["notice"] = "Pick an answer or type one."
            draw_chat()
            return
        steer(c["target"]["jobId"], text, "The answer is on its way to the run")

    def draw_answer(c, add):
        q = c["target"]
        waiting = len(c["questions"])
        add(header(q.get("brief") or q.get("title") or "", f"1 of {waiting} waiting" if waiting > 1 else "Needs your answer"))
        ctx = Gtk.Box(spacing=4)
        ctx.pack_start(chat_label("The run waits for this answer; it continues when you send it.", "muted", 36), False, False, 0)
        ctx.pack_start(chat_button("Open the run", lambda: (open_dashboard(target="#/jobs/" + str(q.get("jobId"))), close_chat(True)), "link"), False, False, 0)
        add(ctx)
        add(chat_label(q.get("question"), "head"))
        listed = ([q["suggested"]] if q.get("suggested") else []) + [o for o in (q.get("options") or []) if o and o != q.get("suggested")]
        option_list(c, add, listed, c.get("pick") or "", q.get("suggested"))
        frame, view = composer("Or type your answer...", "", 2, "Send the answer (Enter)", send_answer)
        view.connect("key-press-event", lambda _w, e: (send_answer(), True)[1] if e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and not e.state & Gdk.ModifierType.SHIFT_MASK else False)
        add(frame)
        add(chat_label("Picking an option does not send it: press Enter or the arrow.", "muted"))
        c["answer_view"] = view
        selected = [o for o in c["options"] if o.get_style_context().has_class("selected")]
        c["focus"] = selected[0] if selected else view

    def stop_run(job_id):
        dialog = Gtk.MessageDialog(message_type=Gtk.MessageType.QUESTION, buttons=Gtk.ButtonsType.YES_NO, text="Stop the run? Files it already changed stay changed.")
        answer = dialog.run()
        dialog.destroy()
        if answer == Gtk.ResponseType.YES:
            service.call("POST", f"/api/jobs/{job_id}/cancel")
            close_chat(True)
            show_bubble("The run is stopped")

    def draw_steer(c, add):
        j = c["target"]
        add(header(j.get("title") or j.get("id"), "Running"))
        add(chat_label("Send a note to the running task. It reads it at its next step.", "soft"))
        frame, view = composer("A note for the run...", "", 2, "Send the note (Enter)", lambda: steer(j["id"], text_of(view), "The note is on its way to the run"))
        view.connect("key-press-event", lambda w, e: (steer(j["id"], text_of(w), "The note is on its way to the run"), True)[1] if e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and not e.state & Gdk.ModifierType.SHIFT_MASK else False)
        add(frame)
        add(actions([chat_button("Stop the run", lambda: stop_run(j["id"])), chat_button("Open in the dashboard", lambda: (open_dashboard(target="#/jobs/" + str(j["id"])), close_chat(True)), "tertiary")]))
        c["focus"] = view

    def chat_keys(_w, e):
        c = chat["state"]
        if c is None:
            return False
        if e.keyval == Gdk.KEY_Escape:
            back()
            return True
        ctrl = e.state & Gdk.ModifierType.CONTROL_MASK
        if ctrl and e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and c["step"] in ("card", "own"):
            start_task(c["step"] == "own")
            return True
        focus = chat["win"].get_focus()
        if isinstance(focus, (Gtk.TextView, Gtk.Entry)):
            return False
        n = e.keyval - Gdk.KEY_1 if Gdk.KEY_1 <= e.keyval <= Gdk.KEY_9 else (e.keyval - Gdk.KEY_KP_1 if Gdk.KEY_KP_1 <= e.keyval <= Gdk.KEY_KP_9 else -1)
        if 0 <= n < len(c["options"]):
            b = c["options"][n]
            if c["step"] == "actions":
                b.clicked()
            else:
                select_option(b)
                b.grab_focus()
            return True
        if e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and c["step"] == "question" and not isinstance(focus, Gtk.Button):
            next_question()
            return True
        if e.keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and c["step"] == "answer" and not isinstance(focus, Gtk.Button):
            send_answer()
            return True
        return False

    def quick_chat(drop=None, fresh=False):
        """Answer a waiting question, steer a running job, or give a new task - the dashboard pet's Quick Chat."""
        if chat["win"] is not None and not fresh:
            chat["win"].show()
            chat["win"].present()
            draw_chat()
            return
        if chat["win"] is not None:
            close_chat(True)
        status = service.call("GET", "/api/status")
        if not status:
            notify("Reckon", "The service is not running.", "")
            return
        attention = service.call("GET", "/api/attention") or {"questions": []}
        workspaces = [w for w in status.get("workspaces", []) if isinstance(w, str)]
        chat["state"] = {"questions": [q for q in attention.get("questions", []) if q.get("allowed")], "running": running_jobs(), "workspaces": workspaces,
                         "workspace": workspaces[0] if workspaces else "", "drop": drop, "local_skipped": [], "step": "actions" if drop else "home",
                         "refine": None, "answers": {}, "qi": 0, "draft": "", "busy": None, "job": None, "target": None, "options": [], "pick": "",
                         "notice": "", "full": False, "own_text": "", "own_write": True, "own_until": "", "focus": None, "elapsed": None}
        win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
        win.set_title("Reckon Quick Chat")
        win.set_decorated(False)
        win.set_keep_above(True)
        win.set_skip_taskbar_hint(True)
        win.set_type_hint(Gdk.WindowTypeHint.UTILITY)
        visual = win.get_screen().get_rgba_visual()
        if visual is not None and win.get_screen().is_composited():
            win.set_visual(visual)
            win.set_app_paintable(True)
        css(win, "reckon-chat")
        win.connect("key-press-event", chat_keys)
        panel = css(Gtk.Box(orientation=Gtk.Orientation.VERTICAL), "reckon-panel")
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        box.set_border_width(12)
        box.set_size_request(width, -1)
        panel.pack_start(box, True, True, 0)
        win.add(panel)
        win.connect("destroy", lambda *_: chat.update(win=None, box=None, state=None))
        chat.update(win=win, box=box)
        desk["chat"] = win
        draw_chat()
        win.show_all()

    # A status note near the pet: short-lived, never takes the focus.
    bubble = {"win": None}

    def note_window():
        if bubble["win"] is not None:
            bubble["win"].destroy()
            bubble["win"] = None
        b = Gtk.Window(type=Gtk.WindowType.POPUP)
        visual = b.get_screen().get_rgba_visual()
        if visual is not None and b.get_screen().is_composited():
            b.set_visual(visual)
            b.set_app_paintable(True)
        css(b, "reckon-chat")
        return b

    def place_note(b):
        w, h = b.get_size()
        display = Gdk.Display.get_default()
        if desk["win"] is not None:
            px, py = desk["win"].get_position()
            work = display.get_monitor_at_point(px, py).get_workarea()
            x, y = px + (desk["size"] - w) // 2, py - h - 6
            if y < work.y:
                y = py + desk["size"] + 6
        else:
            work = (display.get_primary_monitor() or display.get_monitor(0)).get_workarea()
            x, y = work.x + work.width - w - 16, work.y + work.height - h - 16
        b.move(max(work.x, min(work.x + work.width - w, x)), max(work.y, min(work.y + work.height - h, y)))

    def show_bubble(text):
        if not text:
            return
        if desk["win"] is None:
            notify("Reckon", text, "")
            return
        b = note_window()
        panel = css(Gtk.EventBox(), "reckon-panel")
        lab = chat_label(text if len(text) <= 70 else text[:67] + "...")
        for side in ("start", "end"):
            getattr(lab, f"set_margin_{side}")(12)
        lab.set_margin_top(7)
        lab.set_margin_bottom(7)
        panel.add(lab)
        panel.connect("button-press-event", lambda *_: (quick_chat(), True)[1])
        b.add(panel)
        b.show_all()
        place_note(b)
        bubble["win"] = b

        def gone():
            if bubble["win"] is b:
                b.destroy()
                bubble["win"] = None
            return False
        GLib.timeout_add(5000, gone)

    def show_started(title, task_id):
        """After Start task: what started, with Stop and View; 8 s, longer while the pointer is on it."""
        b = note_window()
        panel = css(Gtk.Box(spacing=10), "reckon-panel")
        panel.set_border_width(8)
        sp = Gtk.Spinner()
        if Gtk.Settings.get_default().get_property("gtk-enable-animations"):
            sp.start()
        panel.pack_start(sp, False, False, 4)
        texts = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        texts.pack_start(chat_label("Started: " + chat_name(title, 34), "title", 30), False, False, 0)
        texts.pack_start(chat_label("Hover the pet to see how it goes", "muted", 30), False, False, 0)
        panel.pack_start(texts, True, True, 0)

        def stop():
            listed = service.call("GET", "/api/jobs?limit=20") or {"jobs": []}
            job = next((j for j in listed.get("jobs", []) if str(j.get("taskId")) == task_id or str(j.get("id")) == task_id), None)
            service.call("POST", f"/api/jobs/{job['id'] if job else task_id}/cancel")
            b.destroy()
            show_bubble("The task is stopped")
        panel.pack_start(chat_button("Stop", stop, "tertiary"), False, False, 0)
        panel.pack_start(chat_button("View", lambda: (open_dashboard(target="#/jobs"), b.destroy())), False, False, 0)
        b.add(panel)
        b.show_all()
        place_note(b)
        bubble["win"] = b

        def gone():
            if bubble["win"] is not b:
                return False
            display = Gdk.Display.get_default()
            pointer = display.get_default_seat().get_pointer().get_position()
            x, y = b.get_position()
            w, h = b.get_size()
            if x <= pointer[1] <= x + w and y <= pointer[2] <= y + h:
                return True
            b.destroy()
            bubble["win"] = None
            return False
        GLib.timeout_add(8000, lambda: GLib.timeout_add(1000, gone) and False)

    def press(_widget, event):
        if event.button == 3:
            wake()
            desk_menu(event)
            return True
        if event.button == 1:
            desk["press"] = (event.x_root, event.y_root, event.time)
        return True

    def motion(_widget, event):
        start = desk["press"]
        if start and abs(event.x_root - start[0]) + abs(event.y_root - start[1]) >= 4:
            desk["press"] = None
            desk["win"].begin_move_drag(1, int(event.x_root), int(event.y_root), event.time)
            GLib.timeout_add(1500, save_place)
        return True

    def release(_widget, event):
        if event.button == 1 and desk["press"]:
            desk["press"] = None
            wake()
            quick_chat()
        return True

    def close_desk():
        if desk["win"] is not None:
            desk["win"].destroy()
        desk.update(win=None, area=None, size=0, key="")

    def show_desk(size):
        if desk["win"] is not None and desk["size"] == size:
            return
        close_desk()
        win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
        win.set_decorated(False)
        win.set_keep_above(True)
        win.set_skip_taskbar_hint(True)
        win.set_skip_pager_hint(True)
        win.set_accept_focus(False)
        win.set_resizable(False)
        win.set_type_hint(Gdk.WindowTypeHint.UTILITY)
        visual = win.get_screen().get_rgba_visual()
        if visual is not None and win.get_screen().is_composited():
            win.set_visual(visual)
        win.set_app_paintable(True)
        win.set_size_request(size, size)
        area = Gtk.DrawingArea()
        area.set_size_request(size, size)
        area.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK | Gdk.EventMask.POINTER_MOTION_MASK)
        area.connect("draw", draw)
        area.connect("button-press-event", press)
        area.connect("motion-notify-event", motion)
        area.connect("button-release-event", release)
        # serve-pet-drop: files and folders dropped on the pet go to the service, which suggests what to do with them.
        area.drag_dest_set(Gtk.DestDefaults.ALL, [Gtk.TargetEntry.new("text/uri-list", 0, 0)], Gdk.DragAction.COPY)
        area.connect("drag-data-received", on_drop)
        win.add(area)
        geometry = Gdk.Display.get_default().get_primary_monitor() or Gdk.Display.get_default().get_monitor(0)
        work = geometry.get_workarea()
        x, y = work.x + work.width - size - 24, work.y + work.height - size - 24
        try:
            with open(place_file, encoding="utf-8") as f:
                saved = json.load(f)
            x = max(work.x, min(int(saved["x"]), work.x + work.width - size))
            y = max(work.y, min(int(saved["y"]), work.y + work.height - size))
        except (OSError, ValueError, KeyError, TypeError):
            pass
        win.move(x, y)
        # The panel follows the pet while it is dragged.
        win.connect("configure-event", lambda *_: (GLib.idle_add(place_chat) if chat["win"] is not None else None, False)[1])
        win.show_all()
        desk.update(win=win, area=area, size=size)

    def set_frames(frames, moving, label):
        desk.update(frames=list(frames), i=0, moving=moving)
        if desk["area"] is not None:
            desk["area"].set_tooltip_text(label)
            desk["area"].queue_draw()
        reshape()

    def update_desk(up):
        if not up:
            if desk["win"] is not None and desk["down"] and desk["key"] != "down":
                set_frames(desk["down"], True, "Reckon: the service is not running")
                desk["key"] = "down"
            return
        st = service.call("GET", "/api/pet/state")
        if not st:
            return
        desk["state"] = st
        syncing[0] = True
        desktop_item.set_active(bool(st.get("desktop")))
        syncing[0] = False
        if not st.get("desktop") or not st.get("shown", True):
            close_desk()
            return
        size = int(st.get("size") or 72)
        show_desk(size)
        desk["job"] = str(st.get("jobId") or "")
        mood = str(st.get("mood") or "idle")
        if mood != desk["mood"]:
            # A transition into done, waiting or failed sounds once, when sounds are on; any change wakes the pet.
            if desk["primed"] and st.get("sounds") and mood in ("done", "waiting", "failed"):
                play_sound(mood)
            if desk["primed"]:
                show_bubble(str(st.get("label") or ""))
            desk.update(mood=mood, since=time.time(), sleeping=False)
        desk["primed"] = True
        if not desk["sleeping"] and mood in ("idle", "done", "cancelled") and time.time() - desk["since"] >= sleep_minutes * 60:
            desk["sleeping"] = True
        worried = "1" if st.get("worried") else "0"
        unread = int(st.get("unread") or 0)
        down_key = f"{st.get('kind')}|{size}"
        if down_key != desk["down_key"]:
            down = strip_frames("mood=idle&pose=crashed", size)
            if down:
                desk.update(down=down, down_key=down_key)
        pose = "sleeping" if desk["sleeping"] else "mood"
        key = f"{st.get('kind')}|{size}|{mood}|{worried}|{unread}|{pose}"
        label = "Reckon: " + str(st.get("label") or "") + (f" - {unread} result(s) not yet looked at" if unread else "")
        if key != desk["key"]:
            frames = strip_frames(f"mood={mood}&pose={pose}&worried={worried}&unread={unread}", size)
            if not frames:
                return
            set_frames(frames, desk["sleeping"] or mood in moving_moods, label)
            desk["key"] = key
        elif desk["area"] is not None:
            desk["area"].set_tooltip_text(label)

    def desk_tick():
        if desk["area"] is not None and desk["moving"] and len(desk["frames"]) > 1:
            desk["i"] = (desk["i"] + 1) % len(desk["frames"])
            desk["area"].queue_draw()
            reshape()
        return True

    def toggle_desktop(item):
        if syncing[0]:
            return
        service.post_json("/api/pet", {"desktop": item.get_active()})
        update_desk(True)

    desktop_item.connect("toggled", toggle_desktop)
    GLib.timeout_add(125, desk_tick)

    def refresh():
        status = service.call("GET", "/api/status")
        rebuild_jobs()
        if not status:
            update_desk(False)
            ind.set_icon_full(icon("down"), "service not running")
            service_item.set_label("Start service")
            pause_item.set_sensitive(False)
            return True
        service_item.set_label("Stop service")
        pause_item.set_sensitive(True)
        update_pet_icons()
        update_desk(True)
        workspaces[:] = [w for w in status.get("workspaces", []) if isinstance(w, str)]
        pause_item.set_label("Resume new tasks" if status.get("paused") else "Pause new tasks")
        attention = service.call("GET", "/api/attention") or {"questions": [], "recent": []}
        recent = attention.get("recent", [])
        state = "paused" if status.get("paused") else "idle"
        if any(r.get("status") == "completed" and minutes_since(r.get("completedAt")) <= 10 for r in recent):
            state = "done"
        if any(r.get("status") == "failed" and minutes_since(r.get("completedAt")) <= 10 for r in recent):
            state = "failed"
        if status.get("queue", {}).get("running"):
            state = "working"
        if attention.get("questions"):
            state = "waiting"
        ind.set_icon_full(icon(state), state)
        for q in attention.get("questions", []):
            key = f"{q.get('jobId')}|{q.get('questionId')}|{q.get('at')}"
            if key not in seen_questions:
                seen_questions.add(key)
                if primed[0]:
                    # ENG-43: the title names the task (its brief), not the generic job title.
                    notify("Reckon asks: " + (q.get("brief") or q.get("title") or ""), q.get("question") or "", "#/jobs/" + q.get("jobId", ""))
        for r in recent:
            if r.get("jobId") not in seen_ended:
                seen_ended.add(r.get("jobId"))
                if primed[0]:
                    word = {"completed": "finished", "failed": "ended NOT DONE", "cancelled": "was cancelled"}.get(r.get("status"), "ended")
                    notify("Reckon: " + (r.get("brief") or r.get("title") or ""), r.get("outcome") or ("The run " + word + "."), "#/jobs/" + r.get("jobId", ""))
        primed[0] = True
        return True

    syncing[0] = True
    autostart_item.set_active(bool(autostart("status").get("enabled")))
    syncing[0] = False
    menu.show_all()
    ind.set_menu(menu)
    refresh()
    GLib.timeout_add_seconds(5, refresh)
    Gtk.main()
    shutil.rmtree(pet_state["dir"], ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
