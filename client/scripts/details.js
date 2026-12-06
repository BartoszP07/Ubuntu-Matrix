(function (global) {
    "use strict";

    function toFinite(val) {
        if (val === null || val === undefined || val === "") {
            return null;
        }
        const num = Number(val);
        return Number.isFinite(num) ? num : null;
    }

    function clampPercent(val) {
        const num = toFinite(val);
        if (num === null) {
            return null;
        }
        return Math.max(0, Math.min(100, Math.round(num)));
    }

    function formatBytes(bytes, decimals = 1) {
        const num = toFinite(bytes);
        if (num === null || num < 0) {
            return "N/A";
        }
        if (num === 0) {
            return "0 B";
        }
        const units = ["B", "KB", "MB", "GB", "TB", "PB"];
        const idx = Math.min(units.length - 1, Math.floor(Math.log(num) / Math.log(1024)));
        if (idx === 0) {
            return `${Math.round(num)} B`;
        }
        const scaled = num / Math.pow(1024, idx);
        return `${scaled.toFixed(decimals)} ${units[idx]}`;
    }

    function formatRate(bytesPerSec) {
        const num = toFinite(bytesPerSec);
        if (num === null || num < 0) {
            return "0 B/s";
        }
        return `${formatBytes(num, num >= 1048576 ? 2 : 1)}/s`;
    }

    function formatUptimeDetailed(seconds) {
        const totalSec = toFinite(seconds);
        if (totalSec === null || totalSec < 0) {
            return "--";
        }
        let rem = Math.floor(totalSec);
        const days = Math.floor(rem / 86400);
        rem %= 86400;
        const hours = Math.floor(rem / 3600);
        rem %= 3600;
        const mins = Math.floor(rem / 60);
        const secs = rem % 60;
        const pad = (n) => String(n).padStart(2, "0");

        if (days > 0) {
            return `${days}d ${hours}h ${pad(mins)}m ${pad(secs)}s`;
        }
        if (hours > 0) {
            return `${hours}h ${pad(mins)}m ${pad(secs)}s`;
        }
        return `${mins}m ${pad(secs)}s`;
    }

    function formatMinutes(minutes) {
        const mins = toFinite(minutes);
        if (mins === null || mins <= 0) {
            return null;
        }
        const rounded = Math.round(mins);
        const hrs = Math.floor(rounded / 60);
        const rem = rounded % 60;
        return hrs > 0 ? `${hrs}h ${rem}m` : `${rem}m`;
    }

    function getThresholdColor(val, warn = 70, crit = 85, invert = false) {
        const num = toFinite(val);
        if (num === null) {
            return "var(--accent-bright)";
        }
        if (invert) {
            if (num <= crit) return "var(--status-offline)";
            if (num <= warn) return "var(--status-errored)";
            return "var(--status-online)";
        }
        if (num >= crit) return "var(--status-offline)";
        if (num >= warn) return "var(--status-errored)";
        return "var(--status-online)";
    }

    function computeBatteryHealth(battery) {
        if (!battery || typeof battery !== "object") {
            return null;
        }
        const maxCap = toFinite(battery.max_capacity);
        if (maxCap === null || maxCap <= 0) {
            return null;
        }
        const rawDesigned = toFinite(battery.designed_capacity);
        const designedCap = rawDesigned !== null &&
            rawDesigned > 0 &&
            rawDesigned >= maxCap * 0.5 &&
            rawDesigned <= maxCap * 3
            ? rawDesigned
            : 35000;

        return clampPercent((maxCap / designedCap) * 100);
    }

    function selectPrimaryNetwork(interfaces, traffic) {
        const ifaceList = Array.isArray(interfaces) ? interfaces : [];
        const trafficList = Array.isArray(traffic) ? traffic : [];

        const primaryIface =
            ifaceList.find((i) => i && i.default && i.ip4) ||
            ifaceList.find((i) => i && !i.virtual && i.ip4) ||
            ifaceList.find((i) => i && i.ip4) ||
            ifaceList[0] ||
            null;

        let matchedTraffic = null;
        if (primaryIface && primaryIface.iface) {
            matchedTraffic = trafficList.find(
                (t) => t && (t.iface === primaryIface.iface || t.interface === primaryIface.iface)
            ) || null;
        }

        if (!matchedTraffic && trafficList.length > 0) {
            matchedTraffic = trafficList.reduce((best, curr) => {
                if (!curr) return best;
                if (!best) return curr;
                const bestBytes = (toFinite(best.rx_bytes) || 0) + (toFinite(best.tx_bytes) || 0);
                const currBytes = (toFinite(curr.rx_bytes) || 0) + (toFinite(curr.tx_bytes) || 0);
                return currBytes > bestBytes ? curr : best;
            }, null);
        }

        return { primaryIface, matchedTraffic };
    }

    function selectPrimaryGpu(graphics) {
        const list = Array.isArray(graphics) ? graphics : [];
        if (list.length === 0) {
            return null;
        }
        let best = list[0];
        let bestScore = -1;
        for (const gpu of list) {
            if (!gpu || typeof gpu !== "object") continue;
            let score = 0;
            for (const key of ["temperature", "power_draw", "clock", "memory", "utilization_gpu", "vram"]) {
                if (toFinite(gpu[key]) !== null) score += 2;
            }
            if (gpu.model) score += 1;
            if (score > bestScore) {
                bestScore = score;
                best = gpu;
            }
        }
        return best;
    }

    function buildSparklineSvg(seriesA, options = {}) {
        const width = 240;
        const height = 44;
        const pad = 3;
        const strokeA = options.stroke || "#ef4444";
        const fillA = options.fill || "rgba(239, 68, 68, 0.14)";
        const seriesB = Array.isArray(options.seriesB) ? options.seriesB : null;
        const strokeB = options.strokeB || "#06b6d4";

        const cleanA = (Array.isArray(seriesA) ? seriesA : []).map(toFinite).filter((v) => v !== null);
        const cleanB = seriesB ? seriesB.map(toFinite).filter((v) => v !== null) : [];

        if (cleanA.length < 2 && cleanB.length < 2) {
            return `<svg class="sparkline-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><line x1="0" y1="${height - pad}" x2="${width}" y2="${height - pad}" stroke="rgba(255,255,255,0.12)" stroke-width="1" stroke-dasharray="3 3" /></svg>`;
        }

        const combined = [...cleanA, ...cleanB];
        const minVal = options.min !== undefined ? options.min : 0;
        const rawMax = options.max !== undefined ? options.max : Math.max(...combined, 1);
        const maxVal = rawMax <= minVal ? minVal + 1 : rawMax;

        const mapPoints = (arr) => {
            if (arr.length === 0) return [];
            if (arr.length === 1) {
                const y = height - pad - ((arr[0] - minVal) / (maxVal - minVal)) * (height - pad * 2);
                return [[0, y], [width, y]];
            }
            return arr.map((val, idx) => {
                const x = (idx / (arr.length - 1)) * width;
                const ratio = Math.max(0, Math.min(1, (val - minVal) / (maxVal - minVal)));
                const y = height - pad - ratio * (height - pad * 2);
                return [Number(x.toFixed(1)), Number(y.toFixed(1))];
            });
        };

        const ptsA = mapPoints(cleanA);
        const polyA = ptsA.map((p) => `${p[0]},${p[1]}`).join(" ");
        const areaA = ptsA.length > 0
            ? `0,${height} ${polyA} ${ptsA[ptsA.length - 1][0]},${height}`
            : "";

        let extraPath = "";
        if (cleanB.length > 0) {
            const ptsB = mapPoints(cleanB);
            const polyB = ptsB.map((p) => `${p[0]},${p[1]}`).join(" ");
            extraPath = `<polyline fill="none" stroke="${strokeB}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" points="${polyB}" />`;
        }

        return `<svg class="sparkline-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">` +
            (areaA ? `<polygon fill="${fillA}" points="${areaA}" />` : "") +
            (polyA ? `<polyline fill="none" stroke="${strokeA}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" points="${polyA}" />` : "") +
            extraPath +
            `</svg>`;
    }

    global.DetailsHelpers = {
        formatBytes,
        formatRate,
        formatUptimeDetailed,
        formatMinutes,
        clampPercent,
        getThresholdColor,
        computeBatteryHealth,
        selectPrimaryNetwork,
        selectPrimaryGpu,
        buildSparklineSvg,
    };

    if (typeof document === "undefined" || typeof document.getElementById !== "function") {
        return;
    }

    const el = (id) => document.getElementById(id);

    const statusDot = el("details-status-dot");
    const statusText = el("details-status-text");
    const intervalSelect = el("details-interval-select");
    const pauseBtn = el("details-pause-btn");
    const refreshBtn = el("details-refresh-btn");
    const copySpecsBtn = el("details-copy-btn");
    const statusBanner = el("details-status-banner");
    const bannerText = el("details-banner-text");
    const retryBtn = el("details-retry-btn");

    const hostTxt = el("host-txt");
    const hostSubTxt = el("host-sub-txt");
    const uptimeTxt = el("uptime-txt");
    const bootTimeTxt = el("boot-time-txt");
    const loadAvgTxt = el("load-avg-txt");
    const loadAvgSubTxt = el("load-avg-sub-txt");
    const processesTxt = el("processes-txt");
    const processesSubTxt = el("processes-sub-txt");

    const cpuModelEl = el("cpu-model");
    const cpuSpeedEl = el("cpu-speed");
    const cpuCoresEl = el("cpu-cores");
    const cpuThreadsEl = el("cpu-threads");
    const cpuLoadEl = el("cpu-load");
    const cpuLoadProg = el("cpu-load-progress");
    const cpuTempEl = el("cpu-temp");
    const cpuTempProg = el("cpu-temp-progress");
    const cpuCoresBars = el("cpu-cores-bars");
    const cpuSparkline = el("cpu-sparkline");
    const cpuHistoryMeta = el("cpu-history-meta");

    const memUsageEl = el("mem-usage");
    const memUsageProg = el("mem-usage-progress");
    const totalMemEl = el("total-memory");
    const usedMemEl = el("used-memory");
    const memSegUsed = el("mem-seg-used");
    const memSegCache = el("mem-seg-cache");
    const memSegFree = el("mem-seg-free");
    const memLegend = el("mem-legend");
    const swapLabel = el("swap-label");
    const swapMeta = el("swap-meta");
    const swapBarFill = el("swap-bar-fill");
    const memSparkline = el("mem-sparkline");
    const memHistoryMeta = el("mem-history-meta");

    const netIfaceName = el("network-iface-name");
    const netIp4 = el("network-ip4");
    const copyIpBtn = el("copy-ip-btn");
    const netType = el("network-type");
    const netSpeed = el("network-speed");
    const netSsid = el("network-ssid");
    const netQuality = el("network-quality");
    const netSignal = el("network-signal");
    const netDown = el("network-download");
    const netUp = el("network-upload");
    const netTotalDown = el("network-total-download");
    const netTotalUp = el("network-total-upload");
    const netInterfacesList = el("network-interfaces-list");
    const netSparkline = el("net-sparkline");
    const netHistoryMeta = el("net-history-meta");

    const powerGrid = el("power-grid");
    const powerNoBattery = el("power-no-battery");
    const maxCapacity = el("max-capacity");
    const currentCapacity = el("current-capacity");
    const batteryExtra = el("battery-extra");
    const chargingTxt = el("charging-txt");
    const powerMeta = el("power-meta");
    const batteryPercent = el("battery-percent");
    const batteryPercentProg = el("battery-percent-progress");
    const batteryHealth = el("battery-health");
    const batteryHealthProg = el("battery-health-progress");

    const gpuModel = el("gpu-model");
    const gpuVram = el("gpu-vram");
    const gpuClockSpeed = el("clock-speed");
    const gpuMemSpeed = el("memory-speed");
    const gpuUtil = el("gpu-util");
    const gpuPower = el("gpu-power");
    const gpuBus = el("gpu-bus");
    const gpuTemp = el("gpu-temp");
    const gpuTempProg = el("gpu-temp-progress");

    const biosRelease = el("bios-release-date");
    const biosVersion = el("bios-version");
    const moboVendor = el("motherboard-manufacturer");
    const moboModel = el("motherboard-model");
    const osDistro = el("os-distro");
    const osBuild = el("os-build");
    const osKernel = el("os-kernel");
    const osPlatform = el("os-platform");

    const disksCountBadge = el("disks-count-badge");
    const disksGrid = el("disks-grid");
    const procSortCpuBtn = el("proc-sort-cpu");
    const procSortMemBtn = el("proc-sort-mem");
    const processesTbody = el("processes-tbody");

    let detailsData = null;
    let pollIntervalMs = 2000;
    let pollTimer = null;
    let ageTimer = null;
    let isPaused = false;
    let inFlight = false;
    let requestSeq = 0;
    let lastUpdatedAt = null;
    let currentPrimaryIp = "";
    let processSortMode = "by_cpu";
    let statusState = "warming";

    function isDetailsActive() {
        return typeof current_page !== "undefined" && current_page === "details";
    }

    function setStatusPill(state, text) {
        statusState = state;
        if (statusDot) {
            statusDot.classList.remove("is-live", "is-paused", "is-warming", "is-error");
            statusDot.classList.add(`is-${state}`);
        }
        if (statusText) {
            statusText.textContent = text;
        }
    }

    function updateAgeText() {
        if (isPaused) {
            setStatusPill("paused", "Paused");
            return;
        }
        if (statusState === "warming" || statusState === "error") {
            return;
        }
        if (!lastUpdatedAt) {
            setStatusPill("live", "Live");
            return;
        }
        const ageSec = Math.max(0, Math.floor((Date.now() - lastUpdatedAt) / 1000));
        setStatusPill("live", ageSec === 0 ? "Live • just now" : `Live • ${ageSec}s ago`);
    }

    function showBanner(message, isError = false) {
        if (!statusBanner || !bannerText) return;
        bannerText.textContent = message;
        statusBanner.classList.toggle("is-error", isError);
        statusBanner.hidden = false;
    }

    function hideBanner() {
        if (!statusBanner) return;
        statusBanner.hidden = true;
    }

    function setGauge(ringEl, textEl, value, suffix, opts = {}) {
        if (!ringEl || !textEl) return;
        const num = toFinite(value);
        if (num === null) {
            ringEl.style.background = "conic-gradient(#2d2d33 0deg, #2d2d33 0deg)";
            textEl.textContent = "N/A";
            textEl.classList.add("is-na");
            return;
        }

        const clamped = Math.max(0, Math.min(100, Math.round(num)));
        const color = getThresholdColor(num, opts.warn ?? 70, opts.crit ?? 85, Boolean(opts.invert));
        ringEl.style.background = `conic-gradient(${color} ${clamped * 3.6}deg, #2d2d33 0deg)`;
        textEl.textContent = `${Math.round(num)}${suffix}`;
        textEl.classList.remove("is-na");
    }

    function flashCopyButton(btn, label) {
        if (!btn) return;
        const original = label || "Copy";
        btn.textContent = "Copied";
        btn.classList.add("is-copied");
        setTimeout(() => {
            btn.textContent = original;
            btn.classList.remove("is-copied");
        }, 1400);
    }

    async function copyToClipboard(text, btn, defaultLabel) {
        if (!text) return;
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
                await navigator.clipboard.writeText(text);
                flashCopyButton(btn, defaultLabel);
                return;
            }
        } catch (_) {
            // Fallback below
        }

        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
            document.execCommand("copy");
            flashCopyButton(btn, defaultLabel);
        } finally {
            ta.remove();
        }
    }

    function renderPerCoreBars(perCore) {
        if (!cpuCoresBars) return;
        const cores = Array.isArray(perCore) ? perCore : [];
        if (cores.length === 0) {
            if (cpuCoresBars.dataset.empty !== "1") {
                cpuCoresBars.textContent = "";
                const emptyMsg = document.createElement("p");
                emptyMsg.className = "data-text data-muted";
                emptyMsg.textContent = "Per-core telemetry unavailable";
                cpuCoresBars.appendChild(emptyMsg);
                cpuCoresBars.dataset.empty = "1";
                cpuCoresBars.dataset.count = "0";
            }
            return;
        }

        if (cpuCoresBars.dataset.count !== String(cores.length)) {
            cpuCoresBars.textContent = "";
            cpuCoresBars.dataset.empty = "0";
            cpuCoresBars.dataset.count = String(cores.length);

            for (let i = 0; i < cores.length; i++) {
                const row = document.createElement("div");
                row.className = "core-bar-row";

                const label = document.createElement("span");
                label.className = "core-bar-label";
                label.textContent = `C${i}`;

                const track = document.createElement("div");
                track.className = "core-bar-track";

                const fill = document.createElement("div");
                fill.className = "core-bar-fill";
                track.appendChild(fill);

                const val = document.createElement("span");
                val.className = "core-bar-val";

                row.appendChild(label);
                row.appendChild(track);
                row.appendChild(val);
                cpuCoresBars.appendChild(row);
            }
        }

        const rows = cpuCoresBars.children;
        for (let i = 0; i < cores.length; i++) {
            const pct = clampPercent(cores[i]) ?? 0;
            const row = rows[i];
            const fill = row.querySelector(".core-bar-fill");
            const val = row.querySelector(".core-bar-val");
            if (fill) {
                fill.style.width = `${pct}%`;
                fill.style.backgroundColor = getThresholdColor(pct, 70, 90);
            }
            if (val) {
                val.textContent = `${pct}%`;
            }
        }
    }

    function renderInterfacesList(interfaces) {
        if (!netInterfacesList) return;
        const active = (Array.isArray(interfaces) ? interfaces : []).filter((i) => i && i.ip4);
        const signature = active.map((i) => `${i.iface}:${i.ip4}`).join("|");
        if (netInterfacesList.dataset.sig === signature) {
            return;
        }
        netInterfacesList.dataset.sig = signature;
        netInterfacesList.textContent = "";

        if (active.length === 0) {
            const none = document.createElement("p");
            none.className = "data-text data-muted";
            none.textContent = "No active IPv4 interfaces detected";
            netInterfacesList.appendChild(none);
            return;
        }

        for (const iface of active) {
            const chip = document.createElement("div");
            chip.className = "iface-chip";

            const nameSpan = document.createElement("span");
            nameSpan.className = "iface-chip-name";
            nameSpan.textContent = iface.iface || iface.type || "net";

            const ipSpan = document.createElement("span");
            ipSpan.textContent = iface.ip4;

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "copy-chip-btn";
            btn.textContent = "Copy";
            btn.addEventListener("click", () => copyToClipboard(iface.ip4, btn, "Copy"));

            chip.appendChild(nameSpan);
            chip.appendChild(ipSpan);
            chip.appendChild(btn);
            netInterfacesList.appendChild(chip);
        }
    }

    function mergeStorageEntries(data) {
        const disks = Array.isArray(data.disks) ? data.disks : [];
        const filesystems = Array.isArray(data.filesystems) ? data.filesystems : [];
        const entries = [];
        const seenMounts = new Set();

        for (const d of disks) {
            if (!d) continue;
            if (d.mount_point) {
                seenMounts.add(d.mount_point);
            }
            entries.push({
                name: d.name || d.device || "Disk",
                mount: d.mount_point || d.device || "Unmounted",
                type: d.type || d.interface_type || "Disk",
                fsType: d.fs_type || null,
                total: toFinite(d.total_size),
                used: toFinite(d.used_space),
                available: toFinite(d.available_space),
                percent: toFinite(d.used_percent),
                smart: d.smart_status || null,
                temp: toFinite(d.temperature),
            });
        }

        for (const fs of filesystems) {
            if (!fs) continue;
            const key = fs.mount || fs.fs;
            if (key && seenMounts.has(key)) continue;
            entries.push({
                name: fs.fs || fs.mount || "Volume",
                mount: fs.mount || fs.fs || "--",
                type: fs.type || "FS",
                fsType: fs.type || null,
                total: toFinite(fs.size),
                used: toFinite(fs.used),
                available: toFinite(fs.available),
                percent: toFinite(fs.use),
                smart: null,
                temp: null,
            });
        }

        return entries;
    }

    function renderStorageCards(data) {
        if (!disksGrid) return;
        const entries = mergeStorageEntries(data);
        if (disksCountBadge) {
            disksCountBadge.textContent = `${entries.length} ${entries.length === 1 ? "volume" : "volumes"}`;
        }

        disksGrid.textContent = "";
        if (entries.length === 0) {
            const empty = document.createElement("p");
            empty.className = "data-text data-muted";
            empty.textContent = "No disks or mounted filesystems reported.";
            disksGrid.appendChild(empty);
            return;
        }

        for (const item of entries) {
            const card = document.createElement("div");
            card.className = "disk-card";

            const top = document.createElement("div");
            top.className = "disk-card-top";

            const titleWrap = document.createElement("div");
            const nameEl = document.createElement("p");
            nameEl.className = "disk-card-name";
            nameEl.textContent = item.name;
            const mountEl = document.createElement("p");
            mountEl.className = "disk-card-mount";
            mountEl.textContent = item.fsType ? `${item.mount} (${item.fsType})` : item.mount;
            titleWrap.appendChild(nameEl);
            titleWrap.appendChild(mountEl);

            const badges = document.createElement("div");
            badges.className = "disk-badges";

            const typeBadge = document.createElement("span");
            typeBadge.className = "disk-badge";
            typeBadge.textContent = item.type;
            badges.appendChild(typeBadge);

            if (item.smart) {
                const smartBadge = document.createElement("span");
                const lower = String(item.smart).toLowerCase();
                let smartClass = "disk-badge";
                if (lower === "ok" || lower === "passed") smartClass += " is-ok";
                else if (lower.includes("warn")) smartClass += " is-warn";
                else if (lower !== "unknown") smartClass += " is-fail";
                smartBadge.className = smartClass;
                smartBadge.textContent = `SMART: ${item.smart}`;
                badges.appendChild(smartBadge);
            }

            if (item.temp !== null) {
                const tempBadge = document.createElement("span");
                tempBadge.className = "disk-badge";
                tempBadge.textContent = `${Math.round(item.temp)}°C`;
                badges.appendChild(tempBadge);
            }

            top.appendChild(titleWrap);
            top.appendChild(badges);

            const track = document.createElement("div");
            track.className = "disk-bar-track";
            const fill = document.createElement("div");
            fill.className = "disk-bar-fill";
            const pct = clampPercent(item.percent) ?? 0;
            fill.style.width = `${pct}%`;
            fill.style.backgroundColor = getThresholdColor(pct, 75, 90);
            track.appendChild(fill);

            const metaRow = document.createElement("div");
            metaRow.className = "disk-meta-row";
            const capSpan = document.createElement("span");
            if (item.used !== null && item.total !== null) {
                capSpan.textContent = `${formatBytes(item.used)} / ${formatBytes(item.total)}`;
            } else if (item.total !== null) {
                capSpan.textContent = `Size: ${formatBytes(item.total)}`;
            } else {
                capSpan.textContent = "Size: N/A";
            }

            const availSpan = document.createElement("span");
            const freeTxt = item.available !== null ? `${formatBytes(item.available)} free` : "";
            const pctTxt = item.percent !== null ? `${Math.round(item.percent)}%` : "N/A";
            availSpan.textContent = freeTxt ? `${pctTxt} • ${freeTxt}` : pctTxt;

            metaRow.appendChild(capSpan);
            metaRow.appendChild(availSpan);

            card.appendChild(top);
            card.appendChild(track);
            card.appendChild(metaRow);
            disksGrid.appendChild(card);
        }
    }

    function renderProcessesTable(data) {
        if (!processesTbody) return;
        const topProcs = data && data.top_processes ? data.top_processes : {};
        const list = Array.isArray(topProcs[processSortMode]) ? topProcs[processSortMode] : [];

        processesTbody.textContent = "";
        if (list.length === 0) {
            const tr = document.createElement("tr");
            const td = document.createElement("td");
            td.colSpan = 6;
            td.className = "proc-empty-cell";
            td.textContent = "No running process breakdown available.";
            tr.appendChild(td);
            processesTbody.appendChild(tr);
            return;
        }

        for (const proc of list) {
            const tr = document.createElement("tr");

            const pidTd = document.createElement("td");
            pidTd.textContent = String(proc.pid ?? "--");

            const nameTd = document.createElement("td");
            nameTd.className = "proc-name-cell";
            nameTd.textContent = proc.name || "unknown";
            nameTd.title = proc.name || "";

            const userTd = document.createElement("td");
            userTd.textContent = proc.user || "--";

            const stateTd = document.createElement("td");
            stateTd.textContent = proc.state || "--";

            const cpuTd = document.createElement("td");
            cpuTd.className = "num-col";
            const cpuWrap = document.createElement("span");
            cpuWrap.className = "proc-meter-cell";
            const cpuTrack = document.createElement("span");
            cpuTrack.className = "proc-meter-track";
            const cpuFill = document.createElement("span");
            cpuFill.className = "proc-meter-fill";
            const cpuVal = clampPercent(proc.cpu) ?? 0;
            cpuFill.style.width = `${cpuVal}%`;
            cpuFill.style.backgroundColor = getThresholdColor(cpuVal, 50, 80);
            cpuTrack.appendChild(cpuFill);
            const cpuTxt = document.createElement("span");
            cpuTxt.textContent = `${(toFinite(proc.cpu) ?? 0).toFixed(1)}%`;
            cpuWrap.appendChild(cpuTrack);
            cpuWrap.appendChild(cpuTxt);
            cpuTd.appendChild(cpuWrap);

            const memTd = document.createElement("td");
            memTd.className = "num-col";
            const memVal = (toFinite(proc.mem) ?? 0).toFixed(1);
            const rss = toFinite(proc.mem_rss);
            memTd.textContent = rss && rss > 0 ? `${memVal}% (${formatBytes(rss * 1024, 0)})` : `${memVal}%`;

            tr.appendChild(pidTd);
            tr.appendChild(nameTd);
            tr.appendChild(userTd);
            tr.appendChild(stateTd);
            tr.appendChild(cpuTd);
            tr.appendChild(memTd);
            processesTbody.appendChild(tr);
        }
    }

    function renderData(data) {
        if (!data || typeof data !== "object") return;

        // Top Bar
        const sys = data.system || {};
        if (hostTxt) hostTxt.textContent = sys.hostname || "Ubuntu Host";
        if (hostSubTxt) {
            hostSubTxt.textContent = [sys.os_distro, sys.os_arch].filter(Boolean).join(" • ") || "--";
        }

        if (uptimeTxt) uptimeTxt.textContent = formatUptimeDetailed(data.uptime);
        if (bootTimeTxt) {
            const upSec = toFinite(data.uptime);
            if (upSec !== null && upSec >= 0) {
                const bootDate = new Date(Date.now() - upSec * 1000);
                bootTimeTxt.textContent = `Since ${bootDate.toLocaleDateString()} ${bootDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
            } else {
                bootTimeTxt.textContent = "--";
            }
        }

        if (loadAvgTxt && loadAvgSubTxt) {
            if (Array.isArray(data.load_avg) && data.load_avg.length === 3) {
                loadAvgTxt.textContent = data.load_avg.map((v) => Number(v).toFixed(2)).join("  ");
                loadAvgSubTxt.textContent = "1m / 5m / 15m";
            } else {
                loadAvgTxt.textContent = "N/A";
                loadAvgSubTxt.textContent = "Linux load average";
            }
        }

        if (processesTxt) processesTxt.textContent = String(data.processes ?? "--");
        if (processesSubTxt) {
            const ps = data.process_summary;
            if (ps && (ps.running !== undefined || ps.sleeping !== undefined)) {
                processesSubTxt.textContent = `${ps.running || 0} running • ${ps.sleeping || 0} sleeping`;
            } else {
                processesSubTxt.textContent = "Total tasks";
            }
        }

        // CPU
        const cpu = data.cpu || {};
        if (cpuModelEl) {
            cpuModelEl.textContent = [cpu.manufacturer, cpu.model].filter(Boolean).join(" ") || "Unknown CPU";
        }
        if (cpuSpeedEl) {
            const spd = toFinite(cpu.speed_current) ?? toFinite(cpu.speed);
            const parts = [];
            if (spd !== null) parts.push(`${spd.toFixed(2)} GHz`);
            if (cpu.governor) parts.push(cpu.governor);
            cpuSpeedEl.textContent = parts.length > 0 ? parts.join(" • ") : "Clock: --";
        }
        if (cpuCoresEl) cpuCoresEl.textContent = `${cpu.cores ?? "--"} Cores`;
        if (cpuThreadsEl) cpuThreadsEl.textContent = `${cpu.threads ?? "--"} Threads`;
        setGauge(cpuLoadProg, cpuLoadEl, cpu.load, "%", { warn: 70, crit: 90 });
        setGauge(cpuTempProg, cpuTempEl, cpu.temp, "°C", { warn: 70, crit: 85 });
        renderPerCoreBars(cpu.per_core);

        const history = Array.isArray(data.history) ? data.history : [];
        const cpuSeries = history.map((h) => h && h.cpu_load).filter((v) => toFinite(v) !== null);
        if (cpuSparkline) {
            cpuSparkline.innerHTML = buildSparklineSvg(cpuSeries, {
                min: 0,
                max: 100,
                stroke: "#ef4444",
                fill: "rgba(239, 68, 68, 0.16)",
            });
        }
        if (cpuHistoryMeta) {
            if (cpuSeries.length > 0) {
                const curr = Math.round(cpuSeries[cpuSeries.length - 1]);
                const peak = Math.round(Math.max(...cpuSeries));
                cpuHistoryMeta.textContent = `Now ${curr}% • Peak ${peak}%`;
            } else {
                cpuHistoryMeta.textContent = "--";
            }
        }

        // Memory
        const mem = data.memory || {};
        const totalMem = toFinite(mem.total_memory) || 0;
        const availMem = toFinite(mem.available_memory) ?? toFinite(mem.free_memory) ?? 0;
        const usedMem = toFinite(mem.used_memory) ?? Math.max(0, totalMem - availMem);
        const cacheMem = toFinite(mem.buffers_cache_memory) || 0;
        const memPct = totalMem > 0 ? (usedMem / totalMem) * 100 : 0;

        setGauge(memUsageProg, memUsageEl, memPct, "%", { warn: 75, crit: 90 });
        if (totalMemEl) totalMemEl.textContent = `Total: ${formatBytes(totalMem)}`;
        if (usedMemEl) {
            usedMemEl.textContent = cacheMem > 0
                ? `Used: ${formatBytes(usedMem)} • Cached: ${formatBytes(cacheMem)}`
                : `Used: ${formatBytes(usedMem)}`;
        }

        const usedPct = totalMem > 0 ? Math.min(100, (usedMem / totalMem) * 100) : 0;
        const cachePct = totalMem > 0 ? Math.min(Math.max(0, 100 - usedPct), (cacheMem / totalMem) * 100) : 0;
        const freePct = Math.max(0, 100 - usedPct - cachePct);
        if (memSegUsed) memSegUsed.style.width = `${usedPct.toFixed(1)}%`;
        if (memSegCache) memSegCache.style.width = `${cachePct.toFixed(1)}%`;
        if (memSegFree) memSegFree.style.width = `${freePct.toFixed(1)}%`;
        if (memLegend) memLegend.textContent = `Free ${formatBytes(availMem)}`;

        const swapTotal = toFinite(mem.swap_total) || 0;
        const swapUsed = toFinite(mem.swap_used) || 0;
        if (swapLabel) swapLabel.textContent = "Swap";
        if (swapTotal > 0) {
            const swapPct = Math.min(100, Math.round((swapUsed / swapTotal) * 100));
            if (swapMeta) swapMeta.textContent = `${formatBytes(swapUsed)} / ${formatBytes(swapTotal)} (${swapPct}%)`;
            if (swapBarFill) swapBarFill.style.width = `${swapPct}%`;
        } else {
            if (swapMeta) swapMeta.textContent = "Disabled";
            if (swapBarFill) swapBarFill.style.width = "0%";
        }

        const memSeries = history.map((h) => h && h.mem_percent).filter((v) => toFinite(v) !== null);
        if (memSparkline) {
            memSparkline.innerHTML = buildSparklineSvg(memSeries, {
                min: 0,
                max: 100,
                stroke: "#f59e0b",
                fill: "rgba(245, 158, 11, 0.14)",
            });
        }
        if (memHistoryMeta) {
            if (memSeries.length > 0) {
                const curr = Math.round(memSeries[memSeries.length - 1]);
                const peak = Math.round(Math.max(...memSeries));
                memHistoryMeta.textContent = `Now ${curr}% • Peak ${peak}%`;
            } else {
                memHistoryMeta.textContent = "--";
            }
        }

        // Network
        const { primaryIface, matchedTraffic } = selectPrimaryNetwork(data.network, data.network_traffic);
        currentPrimaryIp = primaryIface && primaryIface.ip4 ? primaryIface.ip4 : "";
        if (netIfaceName) {
            netIfaceName.textContent = primaryIface
                ? (primaryIface.iface || primaryIface.iface_name || "Primary")
                : "No interface";
        }
        if (netIp4) netIp4.textContent = currentPrimaryIp ? `IPv4: ${currentPrimaryIp}` : "IPv4: N/A";
        if (copyIpBtn) copyIpBtn.hidden = !currentPrimaryIp;
        if (netType) netType.textContent = `Type: ${(primaryIface && primaryIface.type) || "N/A"}`;
        if (netSpeed) {
            const linkMbps = primaryIface ? toFinite(primaryIface.speed) : null;
            netSpeed.textContent = linkMbps !== null && linkMbps > 0 ? `Link: ${linkMbps} Mbps` : "Link: --";
        }

        const wifiList = Array.isArray(data.wifi) ? data.wifi : [];
        let activeWifi = null;
        if (primaryIface && primaryIface.iface) {
            activeWifi = wifiList.find((w) => w && w.iface === primaryIface.iface) || null;
        }
        if (!activeWifi && wifiList.length > 0) {
            activeWifi = wifiList.reduce((best, curr) => {
                if (!curr) return best;
                if (!best) return curr;
                return (toFinite(curr.quality) || 0) > (toFinite(best.quality) || 0) ? curr : best;
            }, null);
        }

        if (activeWifi && activeWifi.ssid) {
            if (netSsid) netSsid.textContent = `SSID: ${activeWifi.ssid}`;
            if (netQuality) netQuality.textContent = `Quality: ${activeWifi.quality ?? "--"}%`;
            if (netSignal) {
                netSignal.textContent = activeWifi.signal_level !== null && activeWifi.signal_level !== undefined
                    ? `Signal: ${activeWifi.signal_level} dBm`
                    : "Signal: --";
            }
        } else {
            if (netSsid) netSsid.textContent = "SSID: Wired / N/A";
            if (netQuality) netQuality.textContent = "Quality: --";
            if (netSignal) netSignal.textContent = "Signal: --";
        }

        if (matchedTraffic) {
            const rxSec = toFinite(matchedTraffic.rx_sec);
            const txSec = toFinite(matchedTraffic.tx_sec);
            const rxBytes = toFinite(matchedTraffic.rx_bytes);
            const txBytes = toFinite(matchedTraffic.tx_bytes);
            if (netDown) {
                netDown.textContent = rxSec !== null
                    ? `Down: ${formatRate(rxSec)}`
                    : `Down: ${matchedTraffic.download_speed || "0.00"} MB/s`;
            }
            if (netUp) {
                netUp.textContent = txSec !== null
                    ? `Up: ${formatRate(txSec)}`
                    : `Up: ${matchedTraffic.upload_speed || "0.00"} MB/s`;
            }
            if (netTotalDown) {
                netTotalDown.textContent = rxBytes !== null
                    ? `Down: ${formatBytes(rxBytes, 2)}`
                    : `Down: ${matchedTraffic.total_downloaded || "0.00"} GB`;
            }
            if (netTotalUp) {
                netTotalUp.textContent = txBytes !== null
                    ? `Up: ${formatBytes(txBytes, 2)}`
                    : `Up: ${matchedTraffic.total_uploaded || "0.00"} GB`;
            }
        } else {
            if (netDown) netDown.textContent = "Down: 0 B/s";
            if (netUp) netUp.textContent = "Up: 0 B/s";
            if (netTotalDown) netTotalDown.textContent = "Down: 0 B";
            if (netTotalUp) netTotalUp.textContent = "Up: 0 B";
        }

        renderInterfacesList(data.network);

        const rxSeries = history.map((h) => h && h.rx_sec).filter((v) => toFinite(v) !== null);
        const txSeries = history.map((h) => h && h.tx_sec).filter((v) => toFinite(v) !== null);
        if (netSparkline) {
            netSparkline.innerHTML = buildSparklineSvg(rxSeries, {
                seriesB: txSeries,
                stroke: "#22c55e",
                fill: "rgba(34, 197, 94, 0.14)",
                strokeB: "#06b6d4",
            });
        }
        if (netHistoryMeta) {
            if (rxSeries.length > 0 || txSeries.length > 0) {
                const lastRx = rxSeries.length > 0 ? rxSeries[rxSeries.length - 1] : 0;
                const lastTx = txSeries.length > 0 ? txSeries[txSeries.length - 1] : 0;
                netHistoryMeta.textContent = `↓ ${formatRate(lastRx)} • ↑ ${formatRate(lastTx)}`;
            } else {
                netHistoryMeta.textContent = "--";
            }
        }

        // Power
        const battery = data.battery || {};
        if (battery.has_battery === false) {
            if (powerGrid) powerGrid.hidden = true;
            if (powerNoBattery) powerNoBattery.hidden = false;
        } else {
            if (powerGrid) powerGrid.hidden = false;
            if (powerNoBattery) powerNoBattery.hidden = true;

            const maxCap = toFinite(battery.max_capacity);
            const currCap = toFinite(battery.current_capacity);
            if (maxCapacity) {
                maxCapacity.textContent = maxCap !== null ? `Max: ${(maxCap / 1000).toFixed(1)}Wh` : "Max: N/A";
            }
            if (currentCapacity) {
                currentCapacity.textContent = currCap !== null ? `Current: ${(currCap / 1000).toFixed(1)}Wh` : "Current: N/A";
            }
            if (batteryExtra) {
                const extras = [];
                const cycles = toFinite(battery.cycle_count);
                const volts = toFinite(battery.voltage);
                if (cycles !== null && cycles > 0) extras.push(`Cycles: ${cycles}`);
                if (volts !== null && volts > 0) extras.push(`${volts.toFixed(2)}V`);
                batteryExtra.textContent = extras.join(" • ") || "--";
            }

            if (chargingTxt) {
                chargingTxt.className = "power-badge";
                if (battery.is_charging) {
                    chargingTxt.textContent = "Charging";
                    chargingTxt.classList.add("charging");
                } else if (battery.ac_connected) {
                    chargingTxt.textContent = "On AC (Full)";
                    chargingTxt.classList.add("ac");
                } else {
                    chargingTxt.textContent = "On Battery";
                    chargingTxt.classList.add("discharging");
                }
            }

            if (powerMeta) {
                const rem = formatMinutes(battery.time_remaining);
                if (rem) {
                    powerMeta.textContent = battery.is_charging ? `${rem} to full` : `${rem} remaining`;
                } else if (battery.ac_connected) {
                    powerMeta.textContent = "AC Connected";
                } else {
                    powerMeta.textContent = "--";
                }
            }

            setGauge(batteryPercentProg, batteryPercent, battery.percent, "%", {
                warn: 25,
                crit: 10,
                invert: true,
            });
            setGauge(batteryHealthProg, batteryHealth, computeBatteryHealth(battery), "%", {
                warn: 75,
                crit: 50,
                invert: true,
            });
        }

        // GPU
        const gpu = selectPrimaryGpu(data.graphics);
        if (gpu) {
            if (gpuModel) gpuModel.textContent = gpu.model || "Integrated Graphics";
            if (gpuVram) {
                const vram = toFinite(gpu.vram);
                gpuVram.textContent = vram !== null && vram > 0
                    ? `VRAM: ${vram} MB${gpu.vram_dynamic ? " (Shared)" : ""}`
                    : (gpu.vram_dynamic ? "VRAM: Shared" : "VRAM: N/A");
            }
            if (gpuClockSpeed) {
                const clk = toFinite(gpu.clock);
                gpuClockSpeed.textContent = clk !== null ? `Clock: ${clk} MHz` : "Clock: N/A";
            }
            if (gpuMemSpeed) {
                const memClk = toFinite(gpu.memory);
                gpuMemSpeed.textContent = memClk !== null ? `Memory: ${memClk} MHz` : "Memory: N/A";
            }
            if (gpuUtil) {
                const util = toFinite(gpu.utilization_gpu);
                gpuUtil.textContent = util !== null ? `Load: ${Math.round(util)}%` : "Load: N/A";
            }
            if (gpuPower) {
                const pwr = toFinite(gpu.power_draw);
                gpuPower.textContent = pwr !== null ? `${pwr} W` : "Power: N/A";
            }
            if (gpuBus) {
                gpuBus.textContent = gpu.bus ? `Bus: ${gpu.bus}` : "Bus: --";
            }
            setGauge(gpuTempProg, gpuTemp, gpu.temperature, "°C", { warn: 75, crit: 88 });
        } else {
            if (gpuModel) gpuModel.textContent = "No GPU detected";
            if (gpuVram) gpuVram.textContent = "--";
            if (gpuClockSpeed) gpuClockSpeed.textContent = "Clock: N/A";
            if (gpuMemSpeed) gpuMemSpeed.textContent = "Memory: N/A";
            if (gpuUtil) gpuUtil.textContent = "Load: N/A";
            if (gpuPower) gpuPower.textContent = "Power: N/A";
            if (gpuBus) gpuBus.textContent = "Bus: --";
            setGauge(gpuTempProg, gpuTemp, null, "°C");
        }

        // System
        if (biosRelease) biosRelease.textContent = `Release: ${sys.bios_release_date || "N/A"}`;
        if (biosVersion) biosVersion.textContent = `Version: ${sys.bios_version || "N/A"}`;
        if (moboVendor) moboVendor.textContent = `Vendor: ${sys.manufacturer || "N/A"}`;
        if (moboModel) moboModel.textContent = `Model: ${sys.model || "N/A"}`;
        if (osDistro) osDistro.textContent = `Distro: ${sys.os_distro || "N/A"}`;
        if (osBuild) osBuild.textContent = `Build: ${sys.os_build || sys.os_release || "N/A"}`;
        if (osKernel) osKernel.textContent = `Kernel: ${sys.os_kernel || "N/A"}`;
        if (osPlatform) {
            const plat = [sys.os_platform, sys.os_arch].filter(Boolean).join(" / ");
            osPlatform.textContent = `Platform: ${plat || "N/A"}`;
        }

        // Storage & Top Processes
        renderStorageCards(data);
        renderProcessesTable(data);
    }

    function clearTimers() {
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
        if (ageTimer) {
            clearInterval(ageTimer);
            ageTimer = null;
        }
    }

    function scheduleNextPoll() {
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
        if (isPaused || !isDetailsActive() || document.hidden) {
            return;
        }
        pollTimer = setTimeout(() => {
            fetchDetails(false);
        }, pollIntervalMs);
    }

    async function fetchDetails(forceRefresh = false) {
        if (inFlight && !forceRefresh) {
            return;
        }

        inFlight = true;
        const seq = ++requestSeq;
        if (forceRefresh && refreshBtn) {
            refreshBtn.disabled = true;
            refreshBtn.textContent = "Refreshing...";
        }

        try {
            const url = forceRefresh ? "/api/sysinfo?refresh=1" : "/api/sysinfo";
            const response = await fetch(url);
            const payload = await response.json().catch(() => ({}));

            if (seq !== requestSeq) {
                return;
            }

            if (response.status === 503) {
                setStatusPill("warming", "Warming up");
                showBanner(payload.error || "Telemetry cache warming up...", false);
                return;
            }

            if (!response.ok) {
                setStatusPill("error", "Error");
                showBanner(payload.error || `Failed to load telemetry (${response.status})`, true);
                return;
            }

            detailsData = payload;
            lastUpdatedAt = Date.now();
            hideBanner();
            renderData(detailsData);
            if (!isPaused) {
                setStatusPill("live", "Live • just now");
            }
        } catch (err) {
            if (seq === requestSeq) {
                setStatusPill("error", "Disconnected");
                showBanner("Unable to reach /api/sysinfo. Check server connection.", true);
            }
        } finally {
            inFlight = false;
            if (refreshBtn) {
                refreshBtn.disabled = false;
                refreshBtn.textContent = "Refresh";
            }
            if (isDetailsActive() && !isPaused && !document.hidden) {
                scheduleNextPoll();
            }
        }
    }

    function buildSpecsSummary(data) {
        if (!data) return "";
        const sys = data.system || {};
        const cpu = data.cpu || {};
        const mem = data.memory || {};
        const { primaryIface } = selectPrimaryNetwork(data.network, data.network_traffic);
        const lines = [
            `Host: ${sys.hostname || "Unknown"} (${[sys.manufacturer, sys.model].filter(Boolean).join(" ") || "Hardware"})`,
            `OS: ${[sys.os_distro, sys.os_release, sys.os_arch].filter(Boolean).join(" ")} | Kernel: ${sys.os_kernel || "N/A"}`,
            `Uptime: ${formatUptimeDetailed(data.uptime)} | Processes: ${data.processes ?? "N/A"}`,
            `CPU: ${[cpu.manufacturer, cpu.model].filter(Boolean).join(" ")} (${cpu.cores ?? "?"}C/${cpu.threads ?? "?"}T) @ ${Math.round(toFinite(cpu.load) ?? 0)}%`,
            `Memory: ${formatBytes(mem.used_memory)} / ${formatBytes(mem.total_memory)}`,
            `IPv4: ${(primaryIface && primaryIface.ip4) || "N/A"} (${(primaryIface && primaryIface.iface) || "N/A"})`,
        ];
        return lines.join("\n");
    }

    // Bind UI Controls
    if (pauseBtn) {
        pauseBtn.addEventListener("click", () => {
            isPaused = !isPaused;
            pauseBtn.textContent = isPaused ? "Resume" : "Pause";
            pauseBtn.classList.toggle("is-active", isPaused);
            if (isPaused) {
                if (pollTimer) {
                    clearTimeout(pollTimer);
                    pollTimer = null;
                }
                setStatusPill("paused", "Paused");
            } else {
                setStatusPill("live", "Live");
                fetchDetails(false);
            }
        });
    }

    if (intervalSelect) {
        intervalSelect.addEventListener("change", () => {
            const next = Number(intervalSelect.value);
            if (Number.isFinite(next) && next >= 1000) {
                pollIntervalMs = next;
                if (isDetailsActive() && !isPaused) {
                    scheduleNextPoll();
                }
            }
        });
    }

    if (refreshBtn) {
        refreshBtn.addEventListener("click", () => {
            fetchDetails(true);
        });
    }

    if (retryBtn) {
        retryBtn.addEventListener("click", () => {
            fetchDetails(true);
        });
    }

    if (copySpecsBtn) {
        copySpecsBtn.addEventListener("click", () => {
            copyToClipboard(buildSpecsSummary(detailsData), copySpecsBtn, "Copy specs");
        });
    }

    if (copyIpBtn) {
        copyIpBtn.addEventListener("click", () => {
            copyToClipboard(currentPrimaryIp, copyIpBtn, "Copy");
        });
    }

    if (procSortCpuBtn && procSortMemBtn) {
        procSortCpuBtn.addEventListener("click", () => {
            processSortMode = "by_cpu";
            procSortCpuBtn.classList.add("active");
            procSortMemBtn.classList.remove("active");
            if (detailsData) renderProcessesTable(detailsData);
        });

        procSortMemBtn.addEventListener("click", () => {
            processSortMode = "by_mem";
            procSortMemBtn.classList.add("active");
            procSortCpuBtn.classList.remove("active");
            if (detailsData) renderProcessesTable(detailsData);
        });
    }

    document.addEventListener("visibilitychange", () => {
        if (!isDetailsActive()) return;
        if (document.hidden) {
            if (pollTimer) {
                clearTimeout(pollTimer);
                pollTimer = null;
            }
        } else if (!isPaused) {
            fetchDetails(false);
        }
    });

    global.OnDetailsPageShown = function () {
        clearTimers();
        ageTimer = setInterval(updateAgeText, 1000);
        if (!isPaused) {
            fetchDetails(false);
        } else {
            updateAgeText();
        }
    };

    global.OnDetailsPageHidden = function () {
        clearTimers();
    };
})(typeof window !== "undefined" ? window : globalThis);
