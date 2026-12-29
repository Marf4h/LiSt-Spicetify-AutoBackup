// @ts-check
// NAME: Listening Stats Auto-Backup
// AUTHOR: Antigravity
// DESCRIPTION: Periodically exports Listening Stats play history (JSON/CSV) to a custom folder or Downloads.

(function ListeningStatsAutoBackup() {
    const CONFIG_KEY = "listening-stats-autobackup:config";
    const STATE_KEY = "listening-stats-autobackup:state";

    const DEFAULT_CONFIG = {
        enabled: true,
        intervalHours: 24, // 1, 6, 12, 24, 48, 168 (7d)
        format: "json-v3", // "json-v3" | "json-array" | "csv" | "both"
        destinationMode: "server", // "server" (custom folder via local receiver) | "download"
        serverUrl: "http://127.0.0.1:48201",
        fallbackToDownload: true,
        notifyOnSuccess: true,
        backupOnStartup: true,
        keepMaxBackups: 30, // 0 = unlimited
    };

    /** @type {typeof DEFAULT_CONFIG} */
    let config = { ...DEFAULT_CONFIG };
    let state = {
        lastBackupTime: 0,
        lastBackupStatus: "Never",
        lastBackupCount: 0,
        lastBackupPath: "",
    };

    function loadSettings() {
        try {
            const raw = localStorage.getItem(CONFIG_KEY);
            if (raw) config = { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
        } catch (e) {
            console.error("[LS-AutoBackup] Failed to load config:", e);
        }

        try {
            const rawState = localStorage.getItem(STATE_KEY);
            if (rawState) state = { ...state, ...JSON.parse(rawState) };
        } catch (e) {
            console.error("[LS-AutoBackup] Failed to load state:", e);
        }
    }

    function saveSettings() {
        try {
            localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
            localStorage.setItem(STATE_KEY, JSON.stringify(state));
        } catch (e) {
            console.error("[LS-AutoBackup] Failed to save settings:", e);
        }
    }

    // --- IndexedDB & Data Extraction ---

    // Ultra-fast count using native IDB count() - takes ~1ms instead of scanning all records
    function getPlayCount() {
        return new Promise((resolve) => {
            try {
                const req = indexedDB.open("listening-stats");
                req.onerror = () => resolve(0);
                req.onsuccess = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains("playEvents")) {
                        db.close();
                        return resolve(0);
                    }
                    const tx = db.transaction("playEvents", "readonly");
                    const countReq = tx.objectStore("playEvents").count();
                    countReq.onsuccess = () => {
                        db.close();
                        resolve(countReq.result || 0);
                    };
                    countReq.onerror = () => {
                        db.close();
                        resolve(0);
                    };
                };
            } catch {
                resolve(0);
            }
        });
    }

    // Fast batch retrieval using store.getAll() - takes ~30ms instead of ~3000ms cursor looping
    function getPlayEvents() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open("listening-stats");
            req.onerror = () => reject(req.error || new Error("Failed to open database"));
            req.onsuccess = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains("playEvents")) {
                    db.close();
                    return resolve([]);
                }
                const tx = db.transaction("playEvents", "readonly");
                const store = tx.objectStore("playEvents");
                const getAllReq = store.getAll();

                getAllReq.onsuccess = () => {
                    db.close();
                    const raw = getAllReq.result || [];
                    const results = raw.map(({ id: _id, resolvedAt: _r, ...item }) => item);
                    // Sort by startedAt ascending
                    results.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
                    resolve(results);
                };
                getAllReq.onerror = () => {
                    db.close();
                    reject(getAllReq.error || new Error("getAll error"));
                };
            };
        });
    }

    function getExportableSettings() {
        const out = {};
        const excluded = [
            "listening-stats:lastfm-api-key",
            "listening-stats:lastfm-provider",
            "listening-stats:statsfm",
        ];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith("listening-stats:") && !excluded.includes(k)) {
                const val = localStorage.getItem(k);
                if (val !== null) out[k] = val;
            }
        }
        return out;
    }

    function csvField(v) {
        if (v === undefined || v === null) return '""';
        let str = String(v);
        if (/^[=+\-@]/.test(str)) str = "'" + str;
        return `"${str.replace(/"/g, '""').replace(/[\r\n]+/g, " ")}"`;
    }

    function buildCsv(events) {
        const header =
            "Track,Artist,Album,Duration (ms),Played (ms),Started At,Ended At,Type,Track URI,Artist URI,Album URI,Album Art";
        const rows = events.map((e) =>
            [
                csvField(e.trackName),
                csvField(e.artistName),
                csvField(e.albumName),
                e.durationMs || 0,
                e.playedMs || 0,
                new Date(e.startedAt || 0).toISOString(),
                new Date(e.endedAt || 0).toISOString(),
                e.type || "play",
                csvField(e.trackUri),
                csvField(e.artistUri),
                csvField(e.albumUri),
                csvField(e.albumArt || ""),
            ].join(",")
        );
        return `${header}\n${rows.join("\n")}\n`;
    }

    function getTimestampString() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, "0");
        const d = String(now.getDate()).padStart(2, "0");
        const hh = String(now.getHours()).padStart(2, "0");
        const mm = String(now.getMinutes()).padStart(2, "0");
        const ss = String(now.getSeconds()).padStart(2, "0");
        return `${y}-${m}-${d}_${hh}-${mm}-${ss}`;
    }

    function triggerBrowserDownload(content, filename, mimeType) {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 15000);
    }

    // --- Backup Execution ---

    async function executeBackup(isManual = false) {
        try {
            console.log("[LS-AutoBackup] Starting backup process...");
            const events = await getPlayEvents();
            if (!events || events.length === 0) {
                console.warn("[LS-AutoBackup] No play events found in database.");
                if (isManual) Spicetify.showNotification("Listening Stats: No history found to export.");
                return;
            }

            const ts = getTimestampString();
            const payloads = [];

            // Prepare payloads based on format setting
            if (config.format === "json-v3" || config.format === "both") {
                const v3Data = {
                    format: "listening-stats",
                    version: 3,
                    appVersion: "3.0",
                    exportedAt: Date.now(),
                    count: events.length,
                    settings: getExportableSettings(),
                    events: events,
                };
                payloads.push({
                    content: JSON.stringify(v3Data, null, 2),
                    filename: `listening-stats-${ts}.json`,
                    mimeType: "application/json",
                    format: "json-v3",
                });
            }

            if (config.format === "json-array") {
                payloads.push({
                    content: JSON.stringify(events, null, 2),
                    filename: `listening-stats-${ts}.json`,
                    mimeType: "application/json",
                    format: "json-array",
                });
            }

            if (config.format === "csv" || config.format === "both") {
                payloads.push({
                    content: buildCsv(events),
                    filename: `listening-stats-${ts}.csv`,
                    mimeType: "text/csv",
                    format: "csv",
                });
            }

            let savedLocally = false;
            let lastSavedPath = "";

            // Method 1: Send to local receiver (saves to custom user folder)
            if (config.destinationMode === "server") {
                try {
                    for (const item of payloads) {
                        const res = await fetch(`${config.serverUrl}/api/backup`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                filename: item.filename,
                                content: item.content,
                                format: item.format,
                                count: events.length,
                            }),
                        });

                        if (!res.ok) {
                            throw new Error(`Server returned status ${res.status}`);
                        }

                        const json = await res.json();
                        if (json && json.savedPath) {
                            lastSavedPath = json.savedPath;
                        }
                    }
                    savedLocally = true;
                } catch (serverErr) {
                    console.warn("[LS-AutoBackup] Local receiver unreachable:", serverErr.message);
                    if (config.fallbackToDownload) {
                        console.log("[LS-AutoBackup] Falling back to direct browser download...");
                        for (const item of payloads) {
                            triggerBrowserDownload(item.content, item.filename, item.mimeType);
                        }
                        lastSavedPath = "Downloads (Fallback)";
                        savedLocally = true;
                    } else {
                        throw new Error(`Local receiver unreachable: ${serverErr.message}`);
                    }
                }
            } else {
                // Method 2: Direct browser download
                for (const item of payloads) {
                    triggerBrowserDownload(item.content, item.filename, item.mimeType);
                }
                lastSavedPath = "Downloads Folder";
                savedLocally = true;
            }

            if (savedLocally) {
                state.lastBackupTime = Date.now();
                state.lastBackupStatus = "Success";
                state.lastBackupCount = events.length;
                state.lastBackupPath = lastSavedPath;
                saveSettings();

                const msg = `Listening Stats: Auto-backup complete (${events.length.toLocaleString()} plays)`;
                console.log(`[LS-AutoBackup] ${msg}. Saved to: ${lastSavedPath}`);
                if (config.notifyOnSuccess || isManual) {
                    Spicetify.showNotification(msg);
                }
            }
        } catch (err) {
            console.error("[LS-AutoBackup] Backup failed:", err);
            state.lastBackupStatus = `Failed: ${err.message}`;
            saveSettings();
            if (isManual) {
                Spicetify.showNotification(`Backup error: ${err.message}`, true);
            }
        }
    }

    // --- Scheduler ---

    function checkSchedule() {
        if (!config.enabled) return;
        const intervalMs = config.intervalHours * 3600 * 1000;
        const now = Date.now();
        const elapsed = now - (state.lastBackupTime || 0);

        if (elapsed >= intervalMs) {
            console.log(`[LS-AutoBackup] Scheduled interval elapsed (${(elapsed / 3600000).toFixed(1)}h >= ${config.intervalHours}h). Triggering backup...`);
            executeBackup(false);
        }
    }

    // --- Settings UI Modal ---

    async function checkServerStatus() {
        try {
            const res = await fetch(`${config.serverUrl}/api/status`, { method: "GET" });
            if (res.ok) {
                const data = await res.json();
                return { ok: true, data };
            }
        } catch {
            // offline
        }
        return { ok: false };
    }

    function openSettingsModal() {
        // Render and display modal IMMEDIATELY (0ms delay) - no awaiting!
        const modalContainer = document.createElement("div");
        modalContainer.className = "ls-backup-modal";

        const lastTimeStr = state.lastBackupTime
            ? new Date(state.lastBackupTime).toLocaleString()
            : "Never";

        const nextBackupStr = state.lastBackupTime && config.enabled
            ? new Date(state.lastBackupTime + config.intervalHours * 3600 * 1000).toLocaleString()
            : (config.enabled ? "Soon (Pending trigger)" : "Disabled");

        const cachedCount = state.lastBackupCount
            ? `${state.lastBackupCount.toLocaleString()} tracks (cached)`
            : "Counting...";

        modalContainer.innerHTML = `
            <style>
                .ls-backup-modal {
                    font-family: var(--font-family, spotify-circular), sans-serif;
                    color: var(--spice-text, #fff);
                    padding: 8px 12px;
                    display: flex;
                    flex-direction: column;
                    gap: 16px;
                }
                .ls-backup-card {
                    background: var(--spice-card, rgba(255, 255, 255, 0.05));
                    border-radius: 8px;
                    padding: 14px 18px;
                }
                .ls-backup-row {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-bottom: 12px;
                }
                .ls-backup-row:last-child {
                    margin-bottom: 0;
                }
                .ls-backup-label {
                    font-weight: 500;
                    font-size: 14px;
                }
                .ls-backup-sub {
                    font-size: 12px;
                    color: var(--spice-subtext, #a7a7a7);
                    margin-top: 2px;
                }
                .ls-backup-select, .ls-backup-input {
                    background: var(--spice-player, #282828);
                    color: var(--spice-text, #fff);
                    border: 1px solid rgba(255, 255, 255, 0.2);
                    border-radius: 4px;
                    padding: 6px 10px;
                    font-size: 13px;
                }
                .ls-backup-btn-primary {
                    background: var(--spice-button, #1ed760);
                    color: #000;
                    border: none;
                    border-radius: 500px;
                    padding: 9px 20px;
                    font-weight: 700;
                    font-size: 13px;
                    cursor: pointer;
                    transition: transform 0.1s ease;
                }
                .ls-backup-btn-primary:hover {
                    transform: scale(1.04);
                }
                .ls-backup-btn-secondary {
                    background: transparent;
                    color: var(--spice-text, #fff);
                    border: 1px solid rgba(255, 255, 255, 0.3);
                    border-radius: 500px;
                    padding: 8px 18px;
                    font-weight: 600;
                    font-size: 13px;
                    cursor: pointer;
                }
                .ls-backup-btn-secondary:hover {
                    border-color: #fff;
                }
                .ls-backup-actions {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-top: 8px;
                }
            </style>

            <div class="ls-backup-card">
                <div style="font-weight: 700; font-size: 15px; margin-bottom: 10px;">Status</div>
                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Total Plays in Database</div>
                        <div class="ls-backup-sub">From IndexedDB play history</div>
                    </div>
                    <div id="ls-play-count" style="font-weight: 700; font-size: 14px;">${cachedCount}</div>
                </div>
                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Storage Used</div>
                        <div class="ls-backup-sub">Stored backup files in destination folder</div>
                    </div>
                    <div id="ls-storage-info" style="font-size: 13px;">Checking storage...</div>
                </div>
                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Last Backup</div>
                        <div class="ls-backup-sub">${state.lastBackupPath ? "Saved to: " + state.lastBackupPath : ""}</div>
                    </div>
                    <div style="font-size: 13px;">${lastTimeStr} (${state.lastBackupStatus})</div>
                </div>
                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Next Scheduled Backup</div>
                    </div>
                    <div style="font-size: 13px;">${nextBackupStr}</div>
                </div>
            </div>

            <div class="ls-backup-card">
                <div style="font-weight: 700; font-size: 15px; margin-bottom: 12px;">Configuration</div>
                
                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Enable Automated Backup</div>
                        <div class="ls-backup-sub">Periodically exports listening history in background</div>
                    </div>
                    <input type="checkbox" id="ls-cfg-enabled" ${config.enabled ? "checked" : ""} style="width: 18px; height: 18px;" />
                </div>

                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Backup Interval</div>
                        <div class="ls-backup-sub">How frequently to take backups</div>
                    </div>
                    <select id="ls-cfg-interval" class="ls-backup-select">
                        <option value="1" ${config.intervalHours === 1 ? "selected" : ""}>Every 1 hour (Testing)</option>
                        <option value="6" ${config.intervalHours === 6 ? "selected" : ""}>Every 6 hours</option>
                        <option value="12" ${config.intervalHours === 12 ? "selected" : ""}>Every 12 hours</option>
                        <option value="24" ${config.intervalHours === 24 ? "selected" : ""}>Every 24 hours (Daily)</option>
                        <option value="48" ${config.intervalHours === 48 ? "selected" : ""}>Every 2 days</option>
                        <option value="168" ${config.intervalHours === 168 ? "selected" : ""}>Every 7 days (Weekly)</option>
                    </select>
                </div>

                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Max Backups to Retain</div>
                        <div class="ls-backup-sub">Oldest backups are automatically deleted when limit is reached</div>
                    </div>
                    <select id="ls-cfg-retain" class="ls-backup-select">
                        <option value="5" ${config.keepMaxBackups === 5 ? "selected" : ""}>Keep last 5 backups</option>
                        <option value="10" ${config.keepMaxBackups === 10 ? "selected" : ""}>Keep last 10 backups</option>
                        <option value="20" ${config.keepMaxBackups === 20 ? "selected" : ""}>Keep last 20 backups</option>
                        <option value="30" ${config.keepMaxBackups === 30 || !config.keepMaxBackups ? "selected" : ""}>Keep last 30 backups (Default)</option>
                        <option value="50" ${config.keepMaxBackups === 50 ? "selected" : ""}>Keep last 50 backups</option>
                        <option value="0" ${config.keepMaxBackups === 0 ? "selected" : ""}>Unlimited (Never delete)</option>
                    </select>
                </div>

                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Export Format</div>
                        <div class="ls-backup-sub">JSON format matches your backup file; CSV opens in Excel</div>
                    </div>
                    <select id="ls-cfg-format" class="ls-backup-select">
                        <option value="json-v3" ${config.format === "json-v3" ? "selected" : ""}>JSON (Listening Stats v3 Full)</option>
                        <option value="json-array" ${config.format === "json-array" ? "selected" : ""}>JSON (Raw Array / v2 style)</option>
                        <option value="csv" ${config.format === "csv" ? "selected" : ""}>CSV Spreadsheet (.csv)</option>
                        <option value="both" ${config.format === "both" ? "selected" : ""}>Both JSON & CSV</option>
                    </select>
                </div>

                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Destination Mode</div>
                        <div class="ls-backup-sub">Save to a custom folder via local receiver, or direct download</div>
                    </div>
                    <select id="ls-cfg-dest" class="ls-backup-select">
                        <option value="server" ${config.destinationMode === "server" ? "selected" : ""}>Custom Folder (via Local Receiver)</option>
                        <option value="download" ${config.destinationMode === "download" ? "selected" : ""}>Browser Downloads Folder</option>
                    </select>
                </div>

                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Local Receiver Status</div>
                        <div class="ls-backup-sub">Server at ${config.serverUrl}</div>
                    </div>
                    <div id="ls-server-status"><span style="color: #aaa;">Connecting...</span></div>
                </div>

                <div class="ls-backup-row">
                    <div>
                        <div class="ls-backup-label">Fallback to Download</div>
                        <div class="ls-backup-sub">If receiver is offline, save to Downloads folder instead of failing</div>
                    </div>
                    <input type="checkbox" id="ls-cfg-fallback" ${config.fallbackToDownload ? "checked" : ""} style="width: 18px; height: 18px;" />
                </div>
            </div>

            <div class="ls-backup-actions">
                <div>
                    <button type="button" class="ls-backup-btn-primary" id="ls-btn-backup-now">Backup Now</button>
                    <button type="button" class="ls-backup-btn-secondary" id="ls-btn-test-server" style="margin-left: 8px;">Test Server</button>
                </div>
                <div>
                    <button type="button" class="ls-backup-btn-primary" id="ls-btn-save">Save Settings</button>
                </div>
            </div>
        `;

        Spicetify.PopupModal.display({
            title: "Listening Stats Auto-Backup Settings",
            content: modalContainer,
            isLarge: true,
        });

        // Fast Asynchronous Background Loading of Track Count & Server Status
        getPlayCount().then((count) => {
            const countEl = modalContainer.querySelector("#ls-play-count");
            if (countEl) countEl.textContent = `${count.toLocaleString()} tracks`;
        });

        function refreshServerInfo() {
            checkServerStatus().then((check) => {
                const badgeEl = modalContainer.querySelector("#ls-server-status");
                const storageEl = modalContainer.querySelector("#ls-storage-info");
                const retainSelect = /** @type {HTMLSelectElement} */ (modalContainer.querySelector("#ls-cfg-retain"));

                if (check.ok && check.data) {
                    if (badgeEl) {
                        badgeEl.innerHTML = `<span style="color: #1ed760; font-weight: bold;">Online (Saving to: ${check.data.backup_directory || "Default"})</span>`;
                    }
                    if (storageEl) {
                        const mb = check.data.total_size_mb !== undefined ? `${check.data.total_size_mb} MB` : "";
                        const maxLimit = check.data.keep_max_backups > 0 ? `Limit: ${check.data.keep_max_backups}` : "Limit: Unlimited";
                        storageEl.innerHTML = `<strong>${check.data.total_backups || 0}</strong> backups stored (${mb}) • ${maxLimit}`;
                    }
                    if (retainSelect && check.data.keep_max_backups !== undefined) {
                        retainSelect.value = String(check.data.keep_max_backups);
                    }
                } else {
                    if (badgeEl) {
                        badgeEl.innerHTML = `<span style="color: #ff5252;">Offline (Run backup_receiver.py)</span>`;
                    }
                    if (storageEl) {
                        storageEl.innerHTML = `<span style="color: #888;">Receiver offline</span>`;
                    }
                }
            });
        }

        refreshServerInfo();

        // Event Listeners inside modal
        const enabledInput = /** @type {HTMLInputElement} */ (modalContainer.querySelector("#ls-cfg-enabled"));
        const intervalSelect = /** @type {HTMLSelectElement} */ (modalContainer.querySelector("#ls-cfg-interval"));
        const retainSelect = /** @type {HTMLSelectElement} */ (modalContainer.querySelector("#ls-cfg-retain"));
        const formatSelect = /** @type {HTMLSelectElement} */ (modalContainer.querySelector("#ls-cfg-format"));
        const destSelect = /** @type {HTMLSelectElement} */ (modalContainer.querySelector("#ls-cfg-dest"));
        const fallbackInput = /** @type {HTMLInputElement} */ (modalContainer.querySelector("#ls-cfg-fallback"));

        const saveBtn = modalContainer.querySelector("#ls-btn-save");
        const backupNowBtn = modalContainer.querySelector("#ls-btn-backup-now");
        const testServerBtn = modalContainer.querySelector("#ls-btn-test-server");

        saveBtn?.addEventListener("click", async () => {
            config.enabled = enabledInput.checked;
            config.intervalHours = Number(intervalSelect.value);
            config.keepMaxBackups = Number(retainSelect.value);
            config.format = formatSelect.value;
            config.destinationMode = destSelect.value;
            config.fallbackToDownload = fallbackInput.checked;
            saveSettings();

            // Sync retention limit to local server if reachable
            try {
                await fetch(`${config.serverUrl}/api/config`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ keep_max_backups: config.keepMaxBackups }),
                });
            } catch {
                // server offline, saved locally
            }

            Spicetify.showNotification("Listening Stats: Backup settings saved!");
            Spicetify.PopupModal.hide();
        });

        backupNowBtn?.addEventListener("click", async () => {
            backupNowBtn.textContent = "Backing up...";
            backupNowBtn.setAttribute("disabled", "true");
            await executeBackup(true);
            backupNowBtn.textContent = "Backup Now";
            backupNowBtn.removeAttribute("disabled");
            Spicetify.PopupModal.hide();
        });

        testServerBtn?.addEventListener("click", async () => {
            testServerBtn.textContent = "Checking...";
            refreshServerInfo();
            const check = await checkServerStatus();
            testServerBtn.textContent = "Test Server";
            if (check.ok) {
                Spicetify.showNotification(`Server connected! ${check.data?.total_backups || 0} backups in folder.`);
            } else {
                Spicetify.showNotification("Cannot connect to backup_receiver.py on localhost:48201", true);
            }
        });
    }

    // --- Init & Bootstrap ---

    async function init() {
        loadSettings();

        // 1. Register Topbar Button (appears in top navigation bar next to search/profile)
        try {
            if (Spicetify.Topbar && Spicetify.Topbar.Button) {
                new Spicetify.Topbar.Button(
                    "Listening Stats Auto-Backup",
                    `<svg role="img" height="16" width="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8.5 1.5a.5.5 0 0 0-1 0v8.793L4.854 7.646a.5.5 0 1 0-.708.708l3.5 3.5a.5.5 0 0 0 .708 0l3.5-3.5a.5.5 0 0 0-.708-.708L8.5 10.293V1.5z"/><path d="M14 14.5a.5.5 0 0 1-.5.5h-11a.5.5 0 0 1 0-1h11a.5.5 0 0 1 .5.5z"/></svg>`,
                    () => openSettingsModal()
                );
            }
        } catch (e) {
            console.error("[LS-AutoBackup] Could not register topbar button:", e);
        }

        // 2. Register Profile Dropdown Menu Item (click profile picture in top right)
        try {
            new Spicetify.Menu.Item(
                "Listening Stats Auto-Backup",
                false,
                () => openSettingsModal()
            ).register();
        } catch (e) {
            console.error("[LS-AutoBackup] Could not register menu item:", e);
        }

        // Run schedule check on launch after a brief stabilization delay (15 seconds)
        setTimeout(() => {
            if (config.backupOnStartup) {
                checkSchedule();
            }
        }, 15000);

        // Periodic schedule verification every 10 minutes
        setInterval(() => {
            checkSchedule();
        }, 10 * 60 * 1000);

        console.log("[LS-AutoBackup] Extension initialized successfully.");
    }

    // Wait for Spicetify to be ready
    function waitForSpicetify() {
        if (window.Spicetify && Spicetify.Player && Spicetify.Menu && Spicetify.PopupModal) {
            init();
        } else {
            setTimeout(waitForSpicetify, 500);
        }
    }

    waitForSpicetify();
})();
