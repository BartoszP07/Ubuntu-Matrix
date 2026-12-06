const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { Duplex } = require("node:stream");
const vm = require("node:vm");

const { createApp } = require("../server/server");
const {
  createSysinfoManager,
  filterFilesystems,
  pairDisks,
  buildTopProcesses,
} = require("../server/sysinfo-manager");

function createMockSysinfo(overrides = {}) {
  let tick = 0;
  return {
    time: () => ({ uptime: 3600 + tick }),
    system: async () => ({ manufacturer: "LENOVO", model: "81X7" }),
    bios: async () => ({ version: "GCCN38WW", releaseDate: "2024-04-06" }),
    osInfo: async () => ({
      platform: "linux",
      distro: "Ubuntu",
      release: "24.04",
      build: "24.04",
      kernel: "6.8.0-generic",
      arch: "x64",
      hostname: "ubuntu-matrix-host",
    }),
    cpu: async () => ({
      manufacturer: "Intel",
      brand: "Pentium Gold 7505",
      physicalCores: 2,
      cores: 4,
      speed: 2.0,
      speedMax: 3.5,
      governor: "schedutil",
    }),
    cpuTemperature: async () => ({ main: 44 + tick, max: 52, cores: [43, 45] }),
    currentLoad: async () => ({
      currentLoad: 18.4,
      currentLoadUser: 12.1,
      currentLoadSystem: 6.3,
      cpus: [{ load: 10 }, { load: 20 }, { load: 25 }, { load: 18 }],
    }),
    cpuCurrentSpeed: async () => ({ avg: 2.4, min: 0.8, max: 3.5 }),
    mem: async () => ({
      total: 12 * 1024 ** 3,
      free: 2 * 1024 ** 3,
      available: 9 * 1024 ** 3,
      active: 2.5 * 1024 ** 3,
      buffcache: 3 * 1024 ** 3,
      swaptotal: 4 * 1024 ** 3,
      swapused: 512 * 1024 ** 2,
      swapfree: 3.5 * 1024 ** 3,
    }),
    battery: async () => ({
      hasBattery: true,
      maxCapacity: 30500,
      currentCapacity: 28000,
      designedCapacity: 0,
      capacityUnit: "mWh",
      isCharging: true,
      acConnected: true,
      percent: 92,
      timeRemaining: 25,
      cycleCount: 142,
      voltage: 8.12,
    }),
    graphics: async () => ({
      controllers: [
        {
          model: "Intel UHD Graphics G4",
          vendor: "Intel",
          bus: "PCI",
          vram: 128,
          vramDynamic: true,
          temperatureGpu: null,
          powerDraw: null,
          clockCore: null,
          clockMemory: null,
        },
      ],
    }),
    diskLayout: async () => [
      {
        device: "/dev/nvme0n1",
        name: "SKHynix_HFM128GD3HX015N",
        type: "NVMe",
        interfaceType: "PCIe",
        size: 128035676160,
        smartStatus: "Ok",
        temperature: 38,
      },
    ],
    fsSize: async () => [
      {
        fs: "/dev/nvme0n1p2",
        mount: "/",
        type: "ext4",
        size: 120000000000,
        used: 36000000000,
        available: 84000000000,
        use: 30,
        rw: true,
      },
      {
        fs: "/dev/loop0",
        mount: "/snap/core22/1",
        type: "squashfs",
        size: 67000000,
        used: 67000000,
        available: 0,
        use: 100,
      },
    ],
    networkInterfaces: async () => [
      {
        iface: "lo",
        internal: true,
        ip4: "127.0.0.1",
        type: "virtual",
      },
      {
        iface: "wlp0s20f3",
        ifaceName: "wlp0s20f3",
        default: true,
        internal: false,
        virtual: false,
        ip4: "10.0.0.25",
        type: "wireless",
        speed: 433,
        operstate: "up",
      },
      {
        iface: "tailscale0",
        ifaceName: "tailscale0",
        default: false,
        internal: false,
        virtual: true,
        ip4: "100.64.10.2",
        type: "virtual",
        speed: null,
        operstate: "up",
      },
    ],
    networkStats: async () => {
      tick += 1;
      return [
        {
          iface: "lo",
          rx_sec: 100,
          tx_sec: 100,
          rx_bytes: 1000,
          tx_bytes: 1000,
        },
        {
          iface: "wlp0s20f3",
          operstate: "up",
          rx_sec: 524288,
          tx_sec: 131072,
          rx_bytes: 5 * 1024 ** 3,
          tx_bytes: 2 * 1024 ** 3,
        },
      ];
    },
    wifiConnections: async () => [
      {
        iface: "wlp0s20f3",
        ssid: "LabNet",
        signalLevel: -58,
        quality: 82,
        frequency: 5180,
      },
    ],
    processes: async () => ({
      all: 164,
      running: 2,
      sleeping: 162,
      blocked: 0,
      list: [
        { pid: 101, name: "node", cpu: 12.5, mem: 4.2, memRss: 95000, user: "bart", state: "running" },
        { pid: 202, name: "llama-server", cpu: 45.1, mem: 38.6, memRss: 2400000, user: "bart", state: "running" },
        { pid: 303, name: "cloudflared", cpu: 1.1, mem: 1.5, memRss: 42000, user: "root", state: "sleeping" },
      ],
    }),
    ...overrides,
  };
}

function invokeApp(app, method, url, body) {
  return new Promise((resolve, reject) => {
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, cb) {
        cb();
      },
    });
    socket.remoteAddress = "127.0.0.1";

    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = {};

    let rawBody = "";
    if (body !== undefined) {
      rawBody = JSON.stringify(body);
      req.headers["content-type"] = "application/json";
      req.headers["content-length"] = String(Buffer.byteLength(rawBody));
    }

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = function (chunk, encoding, cb) {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return origWrite(chunk, encoding, cb);
    };

    res.end = function (chunk, encoding, cb) {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      const result = origEnd(chunk, encoding, cb);
      const rawText = Buffer.concat(chunks).toString("utf8");
      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch (_err) {
        json = null;
      }
      resolve({
        status: res.statusCode,
        text: rawText,
        json: async () => json,
      });
      return result;
    };

    app.handle(req, res, (err) => {
      if (err) {
        reject(err);
      }
    });

    process.nextTick(() => {
      if (rawBody) {
        req.push(rawBody);
      }
      req.complete = true;
      req.push(null);
    });
  });
}

test("filterFilesystems excludes squashfs, tmpfs, snap loops, and zero-size entries", () => {
  const filtered = filterFilesystems([
    { fs: "/dev/sda1", mount: "/", type: "ext4", size: 500e9, used: 100e9, available: 400e9, use: 20 },
    { fs: "/dev/loop1", mount: "/snap/node/123", type: "squashfs", size: 80e6, used: 80e6, available: 0, use: 100 },
    { fs: "tmpfs", mount: "/run", type: "tmpfs", size: 1e9, used: 10e6, available: 990e6, use: 1 },
    { fs: "/dev/sdb1", mount: "/mnt/empty", type: "ext4", size: 0, used: 0, available: 0, use: 0 },
    { fs: "/dev/nvme0n1p1", mount: "/mnt/data", type: "ntfs", size: 256e9, used: 128e9, available: 128e9, use: 50 },
  ]);

  assert.equal(filtered.length, 2);
  assert.deepEqual(filtered.map((f) => f.mount), ["/", "/mnt/data"]);
});

test("pairDisks handles empty partitions/hardware safely and pairs by device prefix & size with SMART metadata", () => {
  const noPart = pairDisks(
    [{ device: "/dev/sda", name: "WD Blue", type: "HD", size: 500e9, smartStatus: "Ok", temperature: 34 }],
    []
  );
  assert.equal(noPart.length, 1);
  assert.equal(noPart[0].mount_point, null);
  assert.equal(noPart[0].smart_status, "Ok");
  assert.equal(noPart[0].temperature, 34);

  assert.deepEqual(pairDisks([], [{ fs: "/dev/sda1", mount: "/", type: "ext4", size: 100e9 }]), []);

  const paired = pairDisks(
    [
      { device: "/dev/nvme0n1", name: "NVMe0", type: "NVMe", size: 128e9, smartStatus: "Ok", temperature: 40 },
      { device: "/dev/sda", name: "HDD0", type: "HD", size: 500e9, smartStatus: "Ok", temperature: 32 },
    ],
    [
      { fs: "/dev/sda1", mount: "/mnt/hdd", type: "ext4", size: 499e9, used: 100e9, available: 399e9, use: 20 },
      { fs: "/dev/nvme0n1p2", mount: "/", type: "ext4", size: 120e9, used: 40e9, available: 80e9, use: 33.3 },
    ]
  );

  assert.equal(paired[0].mount_point, "/");
  assert.equal(paired[0].device, "/dev/nvme0n1p2");
  assert.equal(paired[0].used_space, 40e9);
  assert.equal(paired[1].mount_point, "/mnt/hdd");
  assert.equal(paired[1].available_space, 399e9);
});

test("buildTopProcesses sorts independently by CPU and Memory and respects limit", () => {
  const result = buildTopProcesses(
    [
      { pid: 1, name: "a", cpu: 5.24, mem: 30.16, memRss: 500000, user: "root", state: "sleeping" },
      { pid: 2, name: "b", cpu: 42.87, mem: 8.41, memRss: 120000, user: "bart", state: "running" },
      { pid: 3, name: "c", cpu: 15.0, mem: 12.0, memRss: 200000, user: "bart", state: "running" },
    ],
    2
  );

  assert.equal(result.by_cpu.length, 2);
  assert.deepEqual(result.by_cpu.map((p) => p.pid), [2, 3]);
  assert.deepEqual(result.by_mem.map((p) => p.pid), [1, 3]);
  assert.equal(result.by_cpu[0].cpu, 42.9);
  assert.deepEqual(buildTopProcesses([], 5), { by_cpu: [], by_mem: [] });
});

test("createSysinfoManager & /api/sysinfo: 503 warm-up, resilient probes, history cap, and ?refresh=1", async () => {
  let timeNow = 1000;
  const mockSysinfo = createMockSysinfo({
    cpuTemperature: async () => {
      throw new Error("sensors unavailable");
    },
    wifiConnections: async () => {
      throw new Error("iwconfig missing");
    },
  });

  const manager = createSysinfoManager({
    sysinfo: mockSysinfo,
    os: {
      hostname: () => "fallback-host",
      platform: () => "linux",
      release: () => "6.8.0",
      arch: () => "x64",
      uptime: () => 120,
      cpus: () => [{ model: "Fallback CPU", speed: 2000 }],
      loadavg: () => [0.42, 0.35, 0.28],
    },
    historyLimit: 3,
    dynamicIntervalMs: 60000,
    slowIntervalMs: 60000,
    now: () => (timeNow += 1000),
  });

  const app = createApp({
    sysinfoManager: manager,
    pm2: { connect: (cb) => cb(null), list: (cb) => cb(null, []), disconnect: () => {} },
    enableSysinfo: false,
  });

  try {
    // 1. Before initial poll -> 503
    const warmRes = await invokeApp(app, "GET", "/api/sysinfo");
    assert.equal(warmRes.status, 503);

    // 2. Start & verify 200 + resilience when cpuTemperature and wifiConnections reject
    await manager.start();
    const res1 = await invokeApp(app, "GET", "/api/sysinfo");
    assert.equal(res1.status, 200);
    const body1 = await res1.json();

    assert.equal(body1.system.hostname, "ubuntu-matrix-host");
    assert.equal(body1.cpu.temp, null);
    assert.deepEqual(body1.wifi, []);
    assert.deepEqual(body1.load_avg, [0.42, 0.35, 0.28]);
    assert.equal(body1.disks.length, 1);
    assert.equal(body1.disks[0].mount_point, "/");
    assert.equal(body1.disks[0].smart_status, "Ok");
    assert.equal(body1.top_processes.by_cpu[0].name, "llama-server");
    assert.equal(body1.history.length, 1);

    // 3. Multiple ?refresh=1 calls update updated_at and cap history at historyLimit=3
    await invokeApp(app, "GET", "/api/sysinfo?refresh=1");
    await invokeApp(app, "GET", "/api/sysinfo?refresh=1");
    const res4 = await invokeApp(app, "GET", "/api/sysinfo?refresh=1");
    const body4 = await res4.json();

    assert.ok(body4.updated_at > body1.updated_at);
    assert.equal(body4.history.length, 3);

    // 4. Verify Details UI assets exist and reference matching control IDs
    const html = fs.readFileSync(path.join(__dirname, "..", "client", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "..", "client", "style", "details.css"), "utf8");
    const js = fs.readFileSync(path.join(__dirname, "..", "client", "scripts", "details.js"), "utf8");
    assert.ok(html.includes("details-interval-select"));
    assert.ok(html.includes("processes-tbody"));
    assert.ok(css.includes(".processes-table"));
    assert.ok(js.includes("OnDetailsPageShown"));
  } finally {
    manager.stop();
  }
});

test("client details.js pure helpers format units, compute battery health, pick primary network, and build sparklines", () => {
  const detailsSrc = fs.readFileSync(
    path.join(__dirname, "..", "client", "scripts", "details.js"),
    "utf8"
  );

  const context = {
    window: {},
    document: {
      getElementById: () => null,
      addEventListener: () => {},
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
  };
  context.window = context;

  vm.runInNewContext(detailsSrc, context);
  const h = context.DetailsHelpers;

  assert.equal(h.formatBytes(0), "0 B");
  assert.equal(h.formatBytes(1536, 1), "1.5 KB");
  assert.equal(h.formatBytes(2 * 1024 ** 3, 1), "2.0 GB");
  assert.equal(h.formatRate(524288), "512.0 KB/s");
  assert.equal(h.formatRate(2 * 1024 * 1024), "2.00 MB/s");

  // Battery health: valid designed_capacity vs fallback to 35000mWh
  assert.equal(h.computeBatteryHealth({ max_capacity: 32000, designed_capacity: 40000 }), 80);
  assert.equal(h.computeBatteryHealth({ max_capacity: 30500, designed_capacity: 0 }), 87);

  // selectPrimaryNetwork: supports non-192.168 LAN + Tailscale
  const picked = h.selectPrimaryNetwork(
    [
      { iface: "tailscale0", default: false, virtual: true, ip4: "100.64.0.5" },
      { iface: "eth0", default: true, virtual: false, ip4: "10.0.1.42" },
    ],
    [
      { iface: "tailscale0", rx_bytes: 100, tx_bytes: 100 },
      { iface: "eth0", rx_bytes: 5000, tx_bytes: 2000 },
    ]
  );
  assert.equal(picked.primaryIface.iface, "eth0");
  assert.equal(picked.matchedTraffic.rx_bytes, 5000);

  // Threshold colors
  assert.equal(h.getThresholdColor(40, 70, 85), "var(--status-online)");
  assert.equal(h.getThresholdColor(75, 70, 85), "var(--status-errored)");
  assert.equal(h.getThresholdColor(92, 70, 85), "var(--status-offline)");
  assert.equal(h.getThresholdColor(15, 25, 10, true), "var(--status-errored)");

  // Sparkline SVG
  const svg = h.buildSparklineSvg([10, 30, 20, 50], { min: 0, max: 100 });
  assert.ok(svg.includes("<svg"));
  assert.ok(svg.includes("<polyline"));
});
