const defaultOs = require("os");

const VIRTUAL_FS_TYPES = new Set([
  "squashfs",
  "tmpfs",
  "devtmpfs",
  "overlay",
  "autofs",
  "devfs",
  "tracefs",
  "cgroup",
  "cgroup2",
  "proc",
  "sysfs",
]);

function toFiniteNumber(value, fallback = null) {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toNonNegativeNumber(value, fallback = 0) {
  const num = toFiniteNumber(value, fallback);
  return num !== null && num >= 0 ? num : fallback;
}

function roundTo(value, decimals = 1) {
  const num = toFiniteNumber(value, null);
  if (num === null) {
    return null;
  }
  const factor = Math.pow(10, decimals);
  return Math.round(num * factor) / factor;
}

/**
 * Filters out virtual, loop, snap, and zero-size filesystem entries.
 */
function filterFilesystems(partitions) {
  if (!Array.isArray(partitions)) {
    return [];
  }

  const result = [];
  for (const part of partitions) {
    if (!part || typeof part !== "object") {
      continue;
    }

    const size = toFiniteNumber(part.size, 0);
    if (!(size > 0)) {
      continue;
    }

    const type = String(part.type || "").trim().toLowerCase();
    const mount = String(part.mount || "").trim();
    const fsName = String(part.fs || "").trim();

    if (type && VIRTUAL_FS_TYPES.has(type)) {
      continue;
    }
    if (mount.startsWith("/snap/") || fsName.startsWith("/dev/loop")) {
      continue;
    }

    const used = toNonNegativeNumber(part.used, Math.max(0, size - toNonNegativeNumber(part.available, 0)));
    const available = toNonNegativeNumber(part.available, Math.max(0, size - used));
    const use = toFiniteNumber(part.use, size > 0 ? roundTo((used / size) * 100, 1) : 0);

    result.push({
      fs: fsName,
      mount: mount,
      type: String(part.type || "").trim(),
      size: size,
      used: used,
      available: available,
      use: use !== null ? Math.max(0, Math.min(100, use)) : 0,
      rw: part.rw !== undefined ? part.rw : null,
    });
  }

  return result;
}

/**
 * Pairs physical disk entries with the best matching filesystem partition without crashing on empty inputs.
 */
function pairDisks(hardware, partitions) {
  const drives = Array.isArray(hardware) ? hardware : [];
  const filtered = filterFilesystems(partitions);
  const usedPartitionIndices = new Set();
  const paired = [];

  for (const drive of drives) {
    if (!drive || typeof drive !== "object") {
      continue;
    }

    const driveDevice = String(drive.device || "").trim();
    const driveSize = toNonNegativeNumber(drive.size, 0);

    let matchedIdx = -1;
    if (driveDevice) {
      for (let i = 0; i < filtered.length; i++) {
        if (usedPartitionIndices.has(i)) continue;
        const partFs = filtered[i].fs;
        if (partFs && (partFs === driveDevice || partFs.startsWith(driveDevice))) {
          matchedIdx = i;
          break;
        }
      }
    }

    if (matchedIdx === -1 && filtered.length > 0) {
      let smallestDiff = Infinity;
      for (let i = 0; i < filtered.length; i++) {
        if (usedPartitionIndices.has(i)) continue;
        const diff = Math.abs(driveSize - filtered[i].size);
        if (diff < smallestDiff) {
          smallestDiff = diff;
          matchedIdx = i;
        }
      }
    }

    const partition = matchedIdx !== -1 ? filtered[matchedIdx] : null;
    if (matchedIdx !== -1) {
      usedPartitionIndices.add(matchedIdx);
    }

    const totalSize = driveSize > 0 ? driveSize : (partition ? partition.size : 0);

    paired.push({
      name: drive.name || driveDevice || (partition ? partition.mount || partition.fs : "Disk"),
      type: drive.type || drive.interfaceType || "Disk",
      device: (partition && partition.fs) || driveDevice || null,
      mount_point: partition ? (partition.mount || partition.fs || null) : null,
      fs_type: partition ? (partition.type || null) : null,
      total_size: totalSize,
      used_space: partition ? partition.used : null,
      available_space: partition ? partition.available : null,
      used_percent: partition ? partition.use : null,
      interface_type: drive.interfaceType || null,
      smart_status: drive.smartStatus || null,
      temperature: toFiniteNumber(drive.temperature, null),
    });
  }

  return paired;
}

/**
 * Returns the top processes sorted by CPU and by Memory usage.
 */
function buildTopProcesses(list, limit = 8) {
  if (!Array.isArray(list) || list.length === 0) {
    return { by_cpu: [], by_mem: [] };
  }

  const maxItems = Math.max(1, Number(limit) || 8);
  const mapped = [];

  for (const proc of list) {
    if (!proc || typeof proc !== "object") continue;
    const cpu = roundTo(toNonNegativeNumber(proc.cpu, 0), 1);
    const mem = roundTo(toNonNegativeNumber(proc.mem, 0), 1);
    mapped.push({
      pid: toFiniteNumber(proc.pid, 0),
      name: String(proc.name || proc.command || "unknown"),
      cpu: cpu !== null ? cpu : 0,
      mem: mem !== null ? mem : 0,
      mem_rss: toNonNegativeNumber(proc.memRss, 0),
      user: String(proc.user || ""),
      state: String(proc.state || ""),
    });
  }

  const byCpu = [...mapped]
    .sort((a, b) => (b.cpu - a.cpu) || (b.mem - a.mem))
    .slice(0, maxItems);

  const byMem = [...mapped]
    .sort((a, b) => (b.mem - a.mem) || (b.cpu - a.cpu) || (b.mem_rss - a.mem_rss))
    .slice(0, maxItems);

  return { by_cpu: byCpu, by_mem: byMem };
}

function settledValue(settled, fallback) {
  if (settled && settled.status === "fulfilled" && settled.value !== undefined && settled.value !== null) {
    return settled.value;
  }
  return fallback;
}

/**
 * Creates a 3-tier system telemetry manager backed by systeminformation + Node os.
 */
function createSysinfoManager(options = {}) {
  const sysinfo = options.sysinfo || require("systeminformation");
  const os = options.os || defaultOs;
  const dynamicIntervalMs = Math.max(500, Number(options.dynamicIntervalMs) || 2000);
  const slowIntervalMs = Math.max(1000, Number(options.slowIntervalMs) || 30000);
  const historyLimit = Math.max(1, Number(options.historyLimit) || 45);
  const now = typeof options.now === "function" ? options.now : Date.now;

  let staticSysinfo = null;
  let slowCache = {
    battery: { has_battery: false },
    graphics: [],
    diskLayout: [],
    network: [],
    wifi: [],
  };
  let latestSnapshot = null;
  let history = [];

  let started = false;
  let stopped = false;
  let dynamicTimer = null;
  let slowTimer = null;
  let refreshInFlight = null;

  function buildFallbackStatic() {
    const cpus = typeof os.cpus === "function" ? os.cpus() : [];
    const firstCpu = Array.isArray(cpus) && cpus.length > 0 ? cpus[0] : {};
    return {
      system: {
        manufacturer: "",
        model: "",
        bios_version: "",
        bios_release_date: "",
        os_platform: typeof os.platform === "function" ? os.platform() : "",
        os_distro: "",
        os_release: typeof os.release === "function" ? os.release() : "",
        os_build: "",
        os_kernel: typeof os.release === "function" ? os.release() : "",
        os_arch: typeof os.arch === "function" ? os.arch() : "",
        hostname: typeof os.hostname === "function" ? os.hostname() : "",
      },
      cpu: {
        model: firstCpu.model || "",
        manufacturer: "",
        cores: Array.isArray(cpus) ? cpus.length : 0,
        threads: Array.isArray(cpus) ? cpus.length : 0,
        speed: firstCpu.speed ? roundTo(firstCpu.speed / 1000, 2) : null,
        speed_max: null,
        governor: "",
      },
    };
  }

  async function fetchStatic() {
    const fallback = buildFallbackStatic();
    const [sysRes, biosRes, osRes, cpuRes] = await Promise.allSettled([
      typeof sysinfo.system === "function" ? sysinfo.system() : Promise.resolve({}),
      typeof sysinfo.bios === "function" ? sysinfo.bios() : Promise.resolve({}),
      typeof sysinfo.osInfo === "function" ? sysinfo.osInfo() : Promise.resolve({}),
      typeof sysinfo.cpu === "function" ? sysinfo.cpu() : Promise.resolve({}),
    ]);

    const sysData = settledValue(sysRes, {});
    const biosData = settledValue(biosRes, {});
    const osData = settledValue(osRes, {});
    const cpuData = settledValue(cpuRes, {});

    staticSysinfo = {
      system: {
        manufacturer: sysData.manufacturer || fallback.system.manufacturer,
        model: sysData.model || fallback.system.model,
        bios_version: biosData.version || "",
        bios_release_date: biosData.releaseDate || "",
        os_platform: osData.platform || fallback.system.os_platform,
        os_distro: osData.distro || fallback.system.os_distro,
        os_release: osData.release || fallback.system.os_release,
        os_build: osData.build || "",
        os_kernel: osData.kernel || fallback.system.os_kernel,
        os_arch: osData.arch || fallback.system.os_arch,
        hostname: osData.hostname || fallback.system.hostname,
      },
      cpu: {
        model: cpuData.brand || fallback.cpu.model,
        manufacturer: cpuData.manufacturer || fallback.cpu.manufacturer,
        cores: toFiniteNumber(cpuData.physicalCores, fallback.cpu.cores),
        threads: toFiniteNumber(cpuData.cores, fallback.cpu.threads),
        speed: toFiniteNumber(cpuData.speed, fallback.cpu.speed),
        speed_max: toFiniteNumber(cpuData.speedMax, null),
        governor: cpuData.governor || "",
      },
    };

    return staticSysinfo;
  }

  async function fetchSlow() {
    const [battRes, gfxRes, diskRes, netRes, wifiRes] = await Promise.allSettled([
      typeof sysinfo.battery === "function" ? sysinfo.battery() : Promise.resolve({}),
      typeof sysinfo.graphics === "function" ? sysinfo.graphics() : Promise.resolve({ controllers: [] }),
      typeof sysinfo.diskLayout === "function" ? sysinfo.diskLayout() : Promise.resolve([]),
      typeof sysinfo.networkInterfaces === "function" ? sysinfo.networkInterfaces() : Promise.resolve([]),
      typeof sysinfo.wifiConnections === "function" ? sysinfo.wifiConnections() : Promise.resolve([]),
    ]);

    const battData = settledValue(battRes, null);
    if (battData && typeof battData === "object") {
      slowCache.battery = {
        has_battery: Boolean(battData.hasBattery),
        max_capacity: toFiniteNumber(battData.maxCapacity, null),
        current_capacity: toFiniteNumber(battData.currentCapacity, null),
        designed_capacity: toFiniteNumber(battData.designedCapacity, null),
        capacity_unit: battData.capacityUnit || "mWh",
        is_charging: Boolean(battData.isCharging),
        ac_connected: battData.acConnected !== undefined ? Boolean(battData.acConnected) : null,
        percent: toFiniteNumber(battData.percent, null),
        time_remaining: toFiniteNumber(battData.timeRemaining, null),
        cycle_count: toFiniteNumber(battData.cycleCount, null),
        voltage: toFiniteNumber(battData.voltage, null),
      };
    }

    const gfxData = settledValue(gfxRes, null);
    if (gfxData && Array.isArray(gfxData.controllers)) {
      slowCache.graphics = gfxData.controllers.map((gpu) => ({
        model: gpu.model || "",
        vendor: gpu.vendor || "",
        bus: gpu.bus || "",
        vram: toFiniteNumber(gpu.vram, null),
        vram_dynamic: Boolean(gpu.vramDynamic),
        temperature: toFiniteNumber(gpu.temperatureGpu, null),
        power_draw: toFiniteNumber(gpu.powerDraw, null),
        power_limit: toFiniteNumber(gpu.powerLimit, null),
        clock: toFiniteNumber(gpu.clockCore, null),
        memory: toFiniteNumber(gpu.clockMemory, null),
        utilization_gpu: toFiniteNumber(gpu.utilizationGpu, null),
        utilization_memory: toFiniteNumber(gpu.utilizationMemory, null),
        memory_used: toFiniteNumber(gpu.memoryUsed, null),
        memory_total: toFiniteNumber(gpu.memoryTotal, null),
        fan_speed: toFiniteNumber(gpu.fanSpeed, null),
      }));
    }

    const diskLayoutData = settledValue(diskRes, null);
    if (Array.isArray(diskLayoutData)) {
      slowCache.diskLayout = diskLayoutData;
    }

    const netData = settledValue(netRes, null);
    if (Array.isArray(netData)) {
      slowCache.network = netData
        .filter((iface) => iface && !iface.internal && iface.iface !== "lo")
        .map((iface) => ({
          iface: iface.iface || "",
          iface_name: iface.ifaceName || iface.iface || "",
          default: Boolean(iface.default),
          ip4: iface.ip4 || "",
          ip6: iface.ip6 || "",
          mac: iface.mac || "",
          type: iface.type || "",
          speed: toFiniteNumber(iface.speed, null),
          operstate: iface.operstate || "",
          virtual: Boolean(iface.virtual),
        }));
    }

    const wifiData = settledValue(wifiRes, null);
    if (Array.isArray(wifiData)) {
      slowCache.wifi = wifiData
        .filter((w) => w && typeof w === "object")
        .map((w) => ({
          iface: w.iface || "",
          ssid: w.ssid || "",
          signal_level: toFiniteNumber(w.signalLevel, null),
          quality: toFiniteNumber(w.quality, null),
          frequency: toFiniteNumber(w.frequency, null),
          channel: toFiniteNumber(w.channel, null),
          tx_rate: toFiniteNumber(w.txRate, null),
          security: w.security || "",
        }));
    }
  }

  async function fetchNetworkStatsSafe() {
    if (typeof sysinfo.networkStats !== "function") {
      return [];
    }
    try {
      const statsAll = await sysinfo.networkStats("*");
      if (Array.isArray(statsAll) && statsAll.length > 0) {
        return statsAll;
      }
    } catch (_) {
      // Fallback below
    }
    try {
      const statsDefault = await sysinfo.networkStats();
      return Array.isArray(statsDefault) ? statsDefault : [];
    } catch (_) {
      return [];
    }
  }

  async function fetchDynamic() {
    if (!staticSysinfo) {
      await fetchStatic();
    }

    const [tempRes, loadRes, speedRes, memRes, fsRes, netStatsRes, procRes] = await Promise.allSettled([
      typeof sysinfo.cpuTemperature === "function" ? sysinfo.cpuTemperature() : Promise.resolve({}),
      typeof sysinfo.currentLoad === "function" ? sysinfo.currentLoad() : Promise.resolve({}),
      typeof sysinfo.cpuCurrentSpeed === "function" ? sysinfo.cpuCurrentSpeed() : Promise.resolve({}),
      typeof sysinfo.mem === "function" ? sysinfo.mem() : Promise.resolve({}),
      typeof sysinfo.fsSize === "function" ? sysinfo.fsSize() : Promise.resolve([]),
      fetchNetworkStatsSafe(),
      typeof sysinfo.processes === "function" ? sysinfo.processes() : Promise.resolve({}),
    ]);

    const timeData = typeof sysinfo.time === "function" ? sysinfo.time() : null;
    const uptimeSec = toFiniteNumber(
      timeData && timeData.uptime,
      typeof os.uptime === "function" ? os.uptime() : 0
    );

    const platform = (staticSysinfo && staticSysinfo.system && staticSysinfo.system.os_platform) ||
      (typeof os.platform === "function" ? os.platform() : "");
    const rawLoadAvg = typeof os.loadavg === "function" ? os.loadavg() : null;
    const loadAvg = Array.isArray(rawLoadAvg) && rawLoadAvg.length === 3
      ? (platform === "win32" && rawLoadAvg.every((v) => v === 0)
        ? null
        : rawLoadAvg.map((v) => roundTo(toNonNegativeNumber(v, 0), 2)))
      : null;

    const tempData = settledValue(tempRes, {});
    const loadData = settledValue(loadRes, {});
    const speedData = settledValue(speedRes, {});
    const memData = settledValue(memRes, {});
    const fsRaw = settledValue(fsRes, []);
    const netStatsRaw = settledValue(netStatsRes, []);
    const procData = settledValue(procRes, {});

    const cpuLoadVal = toFiniteNumber(loadData.currentLoad, null);
    const cpuTempVal = toFiniteNumber(tempData.main, null);
    const perCore = Array.isArray(loadData.cpus)
      ? loadData.cpus.map((c) => roundTo(toNonNegativeNumber(c && c.load, 0), 1))
      : [];

    const totalMem = toNonNegativeNumber(memData.total, 0);
    const availableMem = toFiniteNumber(
      memData.available,
      toNonNegativeNumber(memData.free, 0)
    );
    const usedMem = Math.max(0, totalMem - (availableMem !== null ? availableMem : 0));

    const filesystems = filterFilesystems(fsRaw);
    const disks = pairDisks(slowCache.diskLayout, filesystems);

    const networkTraffic = [];
    let totalRxSec = 0;
    let totalTxSec = 0;
    if (Array.isArray(netStatsRaw)) {
      for (const entry of netStatsRaw) {
        if (!entry || entry.iface === "lo") continue;
        const rxSec = toNonNegativeNumber(entry.rx_sec, 0);
        const txSec = toNonNegativeNumber(entry.tx_sec, 0);
        const rxBytes = toNonNegativeNumber(entry.rx_bytes, 0);
        const txBytes = toNonNegativeNumber(entry.tx_bytes, 0);

        totalRxSec += rxSec;
        totalTxSec += txSec;

        networkTraffic.push({
          interface: entry.iface || "",
          iface: entry.iface || "",
          operstate: entry.operstate || "",
          rx_sec: rxSec,
          tx_sec: txSec,
          rx_bytes: rxBytes,
          tx_bytes: txBytes,
          download_speed: (rxSec / (1024 * 1024)).toFixed(2),
          upload_speed: (txSec / (1024 * 1024)).toFixed(2),
          total_downloaded: (rxBytes / 1073741824).toFixed(2),
          total_uploaded: (txBytes / 1073741824).toFixed(2),
        });
      }
    }

    const totalProcesses = toNonNegativeNumber(procData.all, 0);
    const memPercent = totalMem > 0 ? roundTo((usedMem / totalMem) * 100, 1) : 0;
    const timestamp = now();

    history.push({
      ts: timestamp,
      cpu_load: cpuLoadVal !== null ? roundTo(Math.max(0, Math.min(100, cpuLoadVal)), 1) : null,
      cpu_temp: cpuTempVal !== null ? roundTo(cpuTempVal, 1) : null,
      mem_percent: memPercent,
      rx_sec: Math.round(totalRxSec),
      tx_sec: Math.round(totalTxSec),
    });
    if (history.length > historyLimit) {
      history = history.slice(history.length - historyLimit);
    }

    latestSnapshot = {
      uptime: uptimeSec,
      load_avg: loadAvg,
      updated_at: timestamp,
      cpu: {
        ...staticSysinfo.cpu,
        temp: cpuTempVal,
        temp_max: toFiniteNumber(tempData.max, null),
        temp_cores: Array.isArray(tempData.cores) ? tempData.cores.map((t) => toFiniteNumber(t, null)) : [],
        load: cpuLoadVal,
        load_user: toFiniteNumber(loadData.currentLoadUser, null),
        load_system: toFiniteNumber(loadData.currentLoadSystem, null),
        speed_current: toFiniteNumber(speedData.avg, staticSysinfo.cpu.speed),
        speed_min: toFiniteNumber(speedData.min, null),
        speed_max_current: toFiniteNumber(speedData.max, staticSysinfo.cpu.speed_max),
        per_core: perCore,
      },
      memory: {
        total_memory: totalMem,
        free_memory: toNonNegativeNumber(memData.free, 0),
        available_memory: availableMem !== null ? availableMem : 0,
        used_memory: usedMem,
        active_memory: toNonNegativeNumber(memData.active, 0),
        buffers_cache_memory: toNonNegativeNumber(memData.buffcache, 0),
        swap_total: toNonNegativeNumber(memData.swaptotal, 0),
        swap_used: toNonNegativeNumber(memData.swapused, 0),
        swap_free: toNonNegativeNumber(memData.swapfree, 0),
      },
      battery: {
        ...slowCache.battery,
      },
      system: {
        ...staticSysinfo.system,
      },
      graphics: slowCache.graphics,
      processes: totalProcesses,
      process_summary: {
        all: totalProcesses,
        running: toNonNegativeNumber(procData.running, 0),
        sleeping: toNonNegativeNumber(procData.sleeping, 0),
        blocked: toNonNegativeNumber(procData.blocked, 0),
      },
      top_processes: buildTopProcesses(procData.list, 8),
      disks: disks,
      filesystems: filesystems,
      network: slowCache.network,
      wifi: slowCache.wifi,
      network_traffic: networkTraffic,
      history: history.slice(),
    };

    return latestSnapshot;
  }

  function scheduleDynamic() {
    if (stopped) return;
    dynamicTimer = setTimeout(async () => {
      if (stopped) return;
      try {
        await fetchDynamic();
      } catch (err) {
        console.error("Sysinfo dynamic poll error:", err);
      } finally {
        scheduleDynamic();
      }
    }, dynamicIntervalMs);
    if (dynamicTimer && typeof dynamicTimer.unref === "function") {
      dynamicTimer.unref();
    }
  }

  function scheduleSlow() {
    if (stopped) return;
    slowTimer = setTimeout(async () => {
      if (stopped) return;
      try {
        await fetchSlow();
      } catch (err) {
        console.error("Sysinfo slow poll error:", err);
      } finally {
        scheduleSlow();
      }
    }, slowIntervalMs);
    if (slowTimer && typeof slowTimer.unref === "function") {
      slowTimer.unref();
    }
  }

  async function start() {
    if (started && !stopped) {
      return latestSnapshot;
    }
    started = true;
    stopped = false;

    try {
      await fetchStatic();
      await Promise.allSettled([fetchSlow(), fetchDynamic()]);
    } catch (err) {
      console.error("Sysinfo startup error:", err);
    }

    if (!stopped) {
      scheduleDynamic();
      scheduleSlow();
    }

    return latestSnapshot;
  }

  function stop() {
    stopped = true;
    if (dynamicTimer) {
      clearTimeout(dynamicTimer);
      dynamicTimer = null;
    }
    if (slowTimer) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
  }

  function getSnapshot() {
    return latestSnapshot;
  }

  async function refreshNow() {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    refreshInFlight = (async () => {
      if (!staticSysinfo) {
        await fetchStatic();
      }
      await Promise.allSettled([fetchSlow(), fetchDynamic()]);
      return latestSnapshot;
    })().finally(() => {
      refreshInFlight = null;
    });

    return refreshInFlight;
  }

  return {
    start,
    stop,
    getSnapshot,
    refreshNow,
  };
}

module.exports = {
  createSysinfoManager,
  filterFilesystems,
  pairDisks,
  buildTopProcesses,
};
