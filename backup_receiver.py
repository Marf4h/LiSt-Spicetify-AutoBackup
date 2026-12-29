#!/usr/bin/env python3
"""
Listening Stats Auto-Backup Receiver & Automation Service
---------------------------------------------------------
A lightweight background service that:
1. Listens for backup payloads from the Spicetify extension and writes them to your chosen backup directory.
2. (Optional) Watches your Downloads folder for any exported listening-stats-*.json or *.csv and moves them to your backup directory automatically.
3. Automatically rotates and manages backups (retention policy).
"""

import sys
import os
import json
import time
import shutil
import glob
import argparse
from datetime import datetime
from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path

DEFAULT_PORT = 48201
SCRIPT_DIR = Path(__file__).resolve().parent
CONFIG_PATH = SCRIPT_DIR / "backup_config.json"

def get_default_downloads_dir():
    # Detect default Downloads directory on Windows / user home
    user_home = Path.home()
    downloads = user_home / "Downloads"
    if downloads.exists():
        return str(downloads)
    return str(user_home)

DEFAULT_CONFIG = {
    "backup_directory": str(SCRIPT_DIR / "backups"),
    "port": DEFAULT_PORT,
    "keep_max_backups": 30,
    "save_latest_copy": True,
    "watch_downloads": True,
    "downloads_directory": get_default_downloads_dir()
}

def load_config():
    if not CONFIG_PATH.exists():
        save_config(DEFAULT_CONFIG)
        return DEFAULT_CONFIG.copy()
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            cfg = json.load(f)
            merged = {**DEFAULT_CONFIG, **cfg}
            return merged
    except Exception as e:
        print(f"[Warning] Failed to read {CONFIG_PATH}: {e}. Using default config.")
        return DEFAULT_CONFIG.copy()

def save_config(cfg):
    try:
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
    except Exception as e:
        print(f"[Error] Failed to save config: {e}")

def ensure_backup_dir(path_str):
    p = Path(path_str).resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p

def get_backup_stats(backup_dir):
    try:
        files = [f for f in backup_dir.glob("listening-stats-*.*") if f.is_file() and "latest" not in f.name]
        total_bytes = sum(f.stat().st_size for f in files)
        return {
            "count": len(files),
            "total_bytes": total_bytes,
            "total_mb": round(total_bytes / (1024 * 1024), 2)
        }
    except Exception:
        return {"count": 0, "total_bytes": 0, "total_mb": 0.0}

def cleanup_old_backups(backup_dir, max_count):
    if max_count <= 0:
        return 0
    removed_count = 0
    try:
        patterns = ["listening-stats-*.json", "listening-stats-*.csv"]
        # Collect all non-latest backup files
        files = []
        for pat in patterns:
            files.extend([f for f in backup_dir.glob(pat) if "latest" not in f.name])
        
        # Sort oldest first
        files.sort(key=lambda x: x.stat().st_mtime)

        if len(files) > max_count:
            to_remove = files[:len(files) - max_count]
            for f in to_remove:
                try:
                    f.unlink()
                    removed_count += 1
                    print(f"[Retention] Removed older backup: {f.name}")
                except Exception as err:
                    print(f"[Error] Failed to remove {f.name}: {err}")
    except Exception as e:
        print(f"[Retention Error] {e}")
    return removed_count

class BackupRequestHandler(BaseHTTPRequestHandler):
    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        config = load_config()
        backup_dir = ensure_backup_dir(config["backup_directory"])

        if self.path == "/api/status" or self.path == "/":
            backups = list(backup_dir.glob("listening-stats-*.*"))
            latest_file = max(backups, key=lambda x: x.stat().st_mtime).name if backups else None
            stats = get_backup_stats(backup_dir)

            resp = {
                "status": "online",
                "service": "Listening Stats Auto-Backup Receiver",
                "backup_directory": str(backup_dir),
                "total_backups": stats["count"],
                "total_size_mb": stats["total_mb"],
                "latest_backup": latest_file,
                "keep_max_backups": config.get("keep_max_backups", 30)
            }
            body = json.dumps(resp, indent=2).encode("utf-8")
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        config = load_config()
        backup_dir = ensure_backup_dir(config["backup_directory"])

        if self.path == "/api/config":
            try:
                content_len = int(self.headers.get("Content-Length", 0))
                raw_body = self.rfile.read(content_len).decode("utf-8")
                updates = json.loads(raw_body)
                
                if "keep_max_backups" in updates:
                    config["keep_max_backups"] = int(updates["keep_max_backups"])
                if "backup_directory" in updates and updates["backup_directory"]:
                    config["backup_directory"] = str(Path(updates["backup_directory"]).resolve())
                    backup_dir = ensure_backup_dir(config["backup_directory"])
                
                save_config(config)
                removed = cleanup_old_backups(backup_dir, config.get("keep_max_backups", 30))
                stats = get_backup_stats(backup_dir)

                resp = {
                    "success": True,
                    "keep_max_backups": config.get("keep_max_backups", 30),
                    "removed_old_backups": removed,
                    "total_backups": stats["count"],
                    "total_size_mb": stats["total_mb"]
                }
                body = json.dumps(resp).encode("utf-8")
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except Exception as e:
                err_resp = {"success": False, "error": str(e)}
                body = json.dumps(err_resp).encode("utf-8")
                self.send_response(400)
                self._send_cors_headers()
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            return
        if self.path == "/api/backup":
            config = load_config()
            backup_dir = ensure_backup_dir(config["backup_directory"])

            try:
                content_len = int(self.headers.get("Content-Length", 0))
                raw_body = self.rfile.read(content_len).decode("utf-8")
                data = json.loads(raw_body)

                filename = data.get("filename")
                content = data.get("content")
                fmt = data.get("format", "json")
                count = data.get("count", 0)

                if not filename or content is None:
                    raise ValueError("Missing filename or content in payload")

                # Sanitize filename
                filename = os.path.basename(filename)
                target_path = backup_dir / filename

                with open(target_path, "w", encoding="utf-8") as f:
                    f.write(content)

                print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Saved backup ({count} plays): {target_path}")

                # Save a copy as 'listening-stats-latest.<ext>' if requested
                if config.get("save_latest_copy", True):
                    ext = target_path.suffix
                    latest_name = f"listening-stats-latest{ext}"
                    latest_path = backup_dir / latest_name
                    shutil.copyfile(target_path, latest_path)

                # Rotate old backups
                cleanup_old_backups(backup_dir, config.get("keep_max_backups", 30))

                resp = {
                    "success": True,
                    "savedPath": str(target_path),
                    "filename": filename,
                    "bytes": len(content.encode("utf-8")),
                    "count": count
                }
                body = json.dumps(resp).encode("utf-8")
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except Exception as e:
                print(f"[Error handling backup] {e}")
                err_resp = {"success": False, "error": str(e)}
                body = json.dumps(err_resp).encode("utf-8")
                self.send_response(500)
                self._send_cors_headers()
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            return

        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        # Mute standard noisy HTTP log requests unless error
        if args and str(args[1]) in ("200", "204"):
            return
        super().log_message(format, *args)

def scan_and_move_downloads():
    config = load_config()
    downloads_dir = Path(config.get("downloads_directory", "")).resolve()
    backup_dir = ensure_backup_dir(config["backup_directory"])

    if not downloads_dir.exists():
        return 0

    moved_count = 0
    patterns = ["listening-stats-*.json", "listening-stats-*.csv"]
    for pat in patterns:
        for file in downloads_dir.glob(pat):
            # Verify file is not still downloading (.crdownload or partial)
            if file.name.endswith(".tmp") or file.name.endswith(".crdownload"):
                continue
            dest = backup_dir / file.name
            try:
                shutil.move(str(file), str(dest))
                print(f"[Downloads Organizer] Moved {file.name} -> {dest}")
                moved_count += 1
            except Exception as e:
                print(f"[Downloads Organizer Error] Failed to move {file.name}: {e}")

    if moved_count > 0:
        cleanup_old_backups(backup_dir, config.get("keep_max_backups", 30))

    return moved_count

def run_server():
    config = load_config()
    port = int(config.get("port", DEFAULT_PORT))
    backup_dir = ensure_backup_dir(config["backup_directory"])

    server_address = ("127.0.0.1", port)
    try:
        httpd = HTTPServer(server_address, BackupRequestHandler)
    except OSError as e:
        print(f"[Error] Port {port} is already in use or unavailable: {e}")
        sys.exit(1)

    print("=" * 65)
    print(" Listening Stats Auto-Backup Receiver")
    print("=" * 65)
    print(f" * Target Backup Directory : {backup_dir}")
    print(f" * Server Listening on     : http://127.0.0.1:{port}")
    print(f" * Max Backups to Retain   : {config.get('keep_max_backups', 30)}")
    print(f" * Downloads Watcher       : {'Enabled' if config.get('watch_downloads') else 'Disabled'}")
    if config.get("watch_downloads"):
        print(f" * Watching Downloads      : {config.get('downloads_directory')}")
    print("=" * 65)
    print("Ready to receive backups from Spicetify extension.")
    print("Press Ctrl+C to stop.\n")

    last_watch_time = time.time()
    try:
        while True:
            # Handle incoming requests with 1-second timeout to allow download watcher check
            httpd.timeout = 1.0
            httpd.handle_request()

            # Every 10 seconds, check downloads folder if watcher is enabled
            if config.get("watch_downloads", True):
                now = time.time()
                if now - last_watch_time >= 10.0:
                    scan_and_move_downloads()
                    last_watch_time = now
    except KeyboardInterrupt:
        print("\nStopping server...")
    finally:
        httpd.server_close()

def main():
    parser = argparse.ArgumentParser(description="Listening Stats Auto-Backup Receiver")
    parser.add_argument("--server", action="store_true", help="Start the backup receiver server")
    parser.add_argument("--set-folder", type=str, help="Set target backup directory")
    parser.add_argument("--max-backups", type=int, help="Set max backups to keep (e.g. 10, or 0 for unlimited)")
    parser.add_argument("--status", action="store_true", help="Check status and configuration")
    parser.add_argument("--organize", action="store_true", help="Scan Downloads folder now and move existing exports")
    parser.add_argument("--port", type=int, help="Set listening port (default 48201)")

    args = parser.parse_args()

    if args.set_folder:
        cfg = load_config()
        abs_path = str(Path(args.set_folder).resolve())
        cfg["backup_directory"] = abs_path
        ensure_backup_dir(abs_path)
        save_config(cfg)
        print(f"[Config Updated] Backup directory set to: {abs_path}")
        return

    if args.max_backups is not None:
        cfg = load_config()
        cfg["keep_max_backups"] = max(0, args.max_backups)
        save_config(cfg)
        b_dir = ensure_backup_dir(cfg["backup_directory"])
        removed = cleanup_old_backups(b_dir, cfg["keep_max_backups"])
        print(f"[Config Updated] Max backups set to: {cfg['keep_max_backups']} (Removed {removed} excess files)")
        return

    if args.port:
        cfg = load_config()
        cfg["port"] = args.port
        save_config(cfg)
        print(f"[Config Updated] Port set to: {args.port}")
        return

    if args.organize:
        print("Scanning Downloads folder for exports...")
        count = scan_and_move_downloads()
        print(f"Done. Moved {count} file(s).")
        return

    if args.status:
        cfg = load_config()
        b_dir = ensure_backup_dir(cfg["backup_directory"])
        files = list(b_dir.glob("listening-stats-*.*"))
        print("\n--- Listening Stats Backup Status ---")
        print(f"Target Directory : {b_dir}")
        print(f"Total Backups    : {len(files)}")
        print(f"Server Port      : {cfg.get('port', DEFAULT_PORT)}")
        print(f"Downloads Folder : {cfg.get('downloads_directory')}")
        if files:
            print("\nRecent Backups:")
            for f in sorted(files, key=lambda x: x.stat().st_mtime, reverse=True)[:5]:
                size_mb = f.stat().st_size / (1024 * 1024)
                mtime = datetime.fromtimestamp(f.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S")
                print(f"  - {f.name} ({size_mb:.2f} MB, modified {mtime})")
        print("-" * 37)
        return

    # Default action: run server
    run_server()

if __name__ == "__main__":
    main()
