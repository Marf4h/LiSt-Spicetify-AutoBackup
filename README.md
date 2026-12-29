# Listening Stats Auto-Backup for Spicetify

Unofficial companion auto-backup tool for [Xndr2/listening-stats](https://github.com/Xndr2/listening-stats). It periodically exports Spotify listening history to local JSON and CSV files, with optional retention and downloads-folder organization.

> **Disclaimer:** This project is not affiliated with, endorsed by, or officially maintained by `Xndr2` or the upstream `listening-stats` project. The upstream project remains the source of the original extension and data format.

## Features

- Periodic background exports on a configurable schedule.
- In-Spotify settings and a manual **Backup Now** action.
- JSON v3, raw JSON array, CSV, or combined JSON and CSV exports.
- Automatic retention with a configurable maximum backup count.
- Optional latest-copy and downloads-folder watcher.
- Local HTTP receiver with a browser-download fallback.

## Architecture

### Spicetify extension

`listening-stats-autobackup.js` runs inside Spicetify and reads Spotify's internal Chromium IndexedDB database named `listening-stats`, using the `playEvents` object store indexed by `startedAt`.

- Events include track, artist, and album names; durations; timestamps; URIs; album art; and play/skip type.
- Internal `id` and `resolvedAt` fields are stripped before export.
- Events are sorted by `startedAt` in ascending order.
- Configuration and state are kept in `localStorage`, including settings read from `listening-stats:*` keys.
- A startup check runs 15 seconds after initialization, followed by a check every 10 minutes.
- UI schedule presets are 1, 6, 12, 24, 48, and 168 hours. The default is 24 hours.
- If the local receiver is unreachable, the extension falls back to a browser download so an export can still be saved.

The Spotify profile menu opens the **Listening Stats Auto-Backup** settings, where you can view the stored event count, choose a schedule and export format, test the receiver connection, and run **Backup Now**.

### Local HTTP receiver

`backup_receiver.py` is the recommended receiver. `backup_receiver.ps1` is a PowerShell alternative.

The receiver binds strictly to `127.0.0.1` on port `48201` by default. The port can be changed in `backup_config.json`.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/` | Receiver information |
| `GET` | `/api/status` | Current receiver and backup status |
| `POST` | `/api/backup` | Submit or trigger a backup |
| `POST` | `/api/config` | Update receiver configuration |

The Python receiver is recommended for the full feature set. The PowerShell receiver is a lighter fallback: pruning runs only on `POST /api/config`, downloads organizing and watching (including the `-Organize` flow) are Python-only, and `0` (unlimited) reporting differs.

### Helper scripts

| Script | Purpose |
| --- | --- |
| `start_backup_receiver.vbs` | Start the receiver quietly in the background |
| `stop_backup_receiver.ps1` | Stop the background receiver |
| `install_autobackup.ps1` | Install and configure the extension and receiver |
| `uninstall_autobackup.ps1` | Uninstall the auto-backup extension and setup |

## Configuration

Copy `backup_config.example.json` to `backup_config.json`. The copied file is gitignored.

```json
{
  "backup_directory": "./backups",
  "port": 48201,
  "keep_max_backups": 30,
  "save_latest_copy": true,
  "watch_downloads": true,
  "downloads_directory": "./downloads"
}
```

| Key | Description |
| --- | --- |
| `backup_directory` | Folder where backup files are written |
| `port` | Local receiver port; default `48201` |
| `keep_max_backups` | Retention limit; default `30`, with `0` for unlimited |
| `save_latest_copy` | Whether to maintain a `listening-stats-latest` copy; default `true` |
| `watch_downloads` | Whether to watch and organize downloaded exports; default `true` |
| `downloads_directory` | Local downloads folder used by the watcher |

Choose local folders that you own and can access. Paths in this example are relative placeholders, not required locations.

## Quick Start

Open PowerShell in this folder and run:

```powershell
.\install_autobackup.ps1
```

The installer will:

1. Ask for your preferred backup destination, or use the default `./backups` folder.
2. Copy `listening-stats-autobackup.js` to Spicetify.
3. Enable the extension and apply the configuration with `spicetify apply`.
4. Start the background receiver with `start_backup_receiver.vbs` and create a Windows Startup shortcut.

To run the recommended Python receiver manually instead:

```bash
python backup_receiver.py --server
```

## Export Formats

### JSON v3 (`json-v3`, default)

The full export has this structure. The zero values are placeholders for the timestamp and event count.

```json
{
  "format": "listening-stats",
  "version": 3,
  "appVersion": "3.0",
  "exportedAt": 0,
  "count": 0,
  "settings": {},
  "events": []
}
```

`exportedAt` is a Unix timestamp in milliseconds. Settings are read from `localStorage`; `lastfm` and `statfm` API key settings are excluded so no API secrets are exported.

### Raw JSON array (`json-array`)

Saves a raw array of event objects, compatible with the upstream listening-stats JSON import format.

### CSV (`csv`)

The CSV header is:

```text
Track,Artist,Album,Duration (ms),Played (ms),Started At,Ended At,Type,Track URI,Artist URI,Album URI,Album Art
```

The exporter uses RFC 4180 escaping and formula-injection protection. Values starting with `=`, `+`, `-`, or `@` are prefixed with `'`.

### Both (`both`)

Saves both a `json-v3` file and a CSV file.

Backup filenames use `listening-stats-YYYY-MM-DD_HH-MM-SS.<ext>`. When `save_latest_copy` is enabled, an additional `listening-stats-latest.<ext>` convenience copy is maintained.

## Retention and Pruning

- The default retention limit is `30` backups.
- UI presets are `5`, `10`, `20`, `30`, `50`, or `0` for unlimited backups.
- Pruning matches `listening-stats-*.json` and `listening-stats-*.csv` files.
- Filenames containing `latest` are excluded from pruning.
- When the limit is exceeded, the oldest backups by modification time are deleted.
- The Python receiver prunes after every backup, configuration update, `--max-backups` command, and downloads-organizer move.

## Security and Privacy Note

- The receiver binds strictly to `127.0.0.1` (loopback only), so it is unreachable from other machines on the LAN or from the internet.
- For Spicetify compatibility, the local receiver uses `Access-Control-Allow-Origin: *`. This means any local web page could technically attempt to reach the loopback API. Only run it on a trusted machine and account.
- `backup_config.json`, `backups/`, personal backup exports, and logs are gitignored so personal data stays local.
- API key settings for `lastfm` and `statfm` are excluded from exports.

## Helper Commands

| Task | Command |
| --- | --- |
| Start the Python receiver | `python backup_receiver.py --server` |
| Check backup status | `python backup_receiver.py --status` |
| Set the target folder | `python backup_receiver.py --set-folder "<folder>"` |
| Set the retention limit | `python backup_receiver.py --max-backups <n>` |
| Set the receiver port | `python backup_receiver.py --port <port>` |
| Scan and organize Downloads | `python backup_receiver.py --organize` |
| Set the folder with the PowerShell receiver | `.\backup_receiver.ps1 -SetFolder "<folder>"` |
| Stop the background receiver | `powershell .\stop_backup_receiver.ps1` |
| Uninstall the extension | `powershell .\uninstall_autobackup.ps1` |

## License

MIT License. See [LICENSE](LICENSE).

Credit to the upstream [Xndr2/listening-stats](https://github.com/Xndr2/listening-stats) project for the original extension and data format.
