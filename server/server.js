// Load libraries
require("dotenv").config();
const express = require("express");
const path = require("path");
const fs = require("fs");
const sysinfo = require("systeminformation");
const multer = require("multer");
const cors = require("cors");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");
const ngrok = require("@ngrok/ngrok");
const defaultMinecraftRouter = require("./minecraft");
const { createPm2Manager } = require("./pm2-manager");
const { createCloudflareManager } = require("./cloudflare-manager");
const { createStorageManager } = require("./storage-manager");
const { createLlamaManager } = require("./llama-manager");
const { createImageManager } = require("./image-manager");

/**
 * Creates the configured Express application without binding a port or connecting to PM2 automatically.
 */
function createApp(options = {}) {
  const app = express();
  const pm2Client = options.pm2 || require("pm2");
  const baseDir = options.baseDir || os.homedir();
  const dashboardPort = options.dashboardPort !== undefined ? options.dashboardPort : process.env.SERVER_PORT;
  const dashboardPid = options.dashboardPid !== undefined ? options.dashboardPid : process.pid;
  const minecraftRouter = options.minecraftRouter || defaultMinecraftRouter;

  const llamaManager = options.llamaManager || createLlamaManager({
    vaultDir: options.llamaVaultDir,
    llamaBin: options.llamaBin,
    port: options.llamaPort,
    contextSize: options.llamaContextSize,
    threads: options.llamaThreads,
    startTimeoutMs: options.llamaStartTimeoutMs,
    idleTimeoutMs: options.llamaIdleTimeoutMs,
    healthIntervalMs: options.llamaHealthIntervalMs,
    configPath: options.llamaConfigPath,
    defaultModel: options.llamaDefaultModel,
    execCommand: options.llamaExecCommand,
    toolTimeoutMs: options.llamaToolTimeoutMs,
    fetch: options.fetch,
    spawn: options.spawn,
  });
  app.locals.llamaManager = llamaManager;

  const imageManager = options.imageManager || createImageManager({
    vaultDir: options.llamaVaultDir,
    sdCliBin: options.sdCliBin,
    outputDir: options.imageOutputDir,
    weightType: options.sdWeightType,
    threads: options.sdThreads,
    timeoutMs: options.sdTimeoutMs,
    beforeGenerate: () => llamaManager.stopServer(),
    spawn: options.spawn,
    fs: options.fs,
  });
  app.locals.imageManager = imageManager;

  const pm2Manager = options.pm2Manager || createPm2Manager({
    pm2: pm2Client,
    baseDir: baseDir,
    execFile: options.execFile,
    platform: options.platform,
    dashboardPort: dashboardPort,
    dashboardPid: dashboardPid,
    verifyTimeoutMs: options.verifyTimeoutMs,
    verifyIntervalMs: options.verifyIntervalMs,
  });

  // Use the static content
  app.use(cors());
  app.use(express.json());
  app.use(express.static(path.join(__dirname, "../client")));
  app.use(express.static(path.join(__dirname, "../client", "scripts")));
  app.use(express.static(path.join(__dirname, "../client", "style")));

  const active_tunnels = new Map();
  const active_ngrok_tunnels = new Map();

  const cloudflareManager = options.cloudflareManager || createCloudflareManager({
    activeTunnels: active_tunnels,
    fetch: options.fetch,
    spawn: options.spawn,
    getCredentials: options.getCloudflareCredentials,
  });

  const storageManager = options.storageManager || createStorageManager({
    roots: options.storageRoots,
  });

  // PM2 -------------------------------------------------------------------------------------------------------------------

  // Api to get pm2 information
  app.get("/api/get-pm2-data", async (req, res) => {
    try {
      const server_stats = await pm2Manager.getPm2Data();
      return res.status(200).json(server_stats);
    } catch (error) {
      console.error("Failed to fetch PM2 data:", error);
      return res.status(500).json({ error: "Failed to fetch PM2 data" });
    }
  });

  // API to get the data of a single server
  app.get("/api/process/:id", async (req, res) => {
    const rawId = String(req.params.id || "").trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ error: "Invalid process ID" });
    }

    const id = Number(rawId);
    try {
      const process_description = await pm2Manager.pm2Describe(id);
      if (!process_description || process_description.length === 0) {
        return res.status(404).json({ error: "Process not found" });
      }
      return res.status(200).json(process_description[0]);
    } catch (err) {
      console.error("Failed to fetch process:", err);
      return res.status(500).json({ error: "Failed to fetch process" });
    }
  });

  // Stop a server
  app.post("/api/process/:id/stop", async (req, res) => {
    const rawId = String(req.params.id || "").trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ error: "Invalid process ID" });
    }

    const pm2_id = Number(rawId);
    try {
      await pm2Manager.pm2StopProcess(pm2_id);
      return res.status(200).json({ ok: true, message: "Process stopped", pm_id: pm2_id });
    } catch (error) {
      console.error("Failed to stop process:", error);
      return res.status(500).json({ error: "Failed to stop process" });
    }
  });

  // Restart a server
  app.post("/api/process/:id/restart", async (req, res) => {
    const rawId = String(req.params.id || "").trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ error: "Invalid process ID" });
    }

    const pm2_id = Number(rawId);
    try {
      await pm2Manager.pm2RestartProcess(pm2_id, { updateEnv: true });
      return res.status(200).json({ ok: true, message: "Process restarted", pm_id: pm2_id });
    } catch (error) {
      console.error("Failed to restart process:", error);
      return res.status(500).json({ error: "Failed to restart process" });
    }
  });

  // Delete a server
  app.post("/api/process/:id/delete", async (req, res) => {
    const rawId = String(req.params.id || "").trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ error: "Invalid process ID" });
    }

    const pm2_id = Number(rawId);
    try {
      await pm2Manager.pm2DeleteProcess(pm2_id);
      return res.status(200).json({ ok: true, message: "Process deleted", pm_id: pm2_id });
    } catch (error) {
      console.error("Failed to delete process:", error);
      return res.status(500).json({ error: "Failed to delete process" });
    }
  });

  // Run git pull in a server's working directory
  app.post("/api/process/:id/git-pull", async (req, res) => {
    const rawId = String(req.params.id || "").trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ error: "Invalid process ID" });
    }

    const pm2_id = Number(rawId);
    try {
      const result = await pm2Manager.gitPullProcess(pm2_id);
      return res.status(result.statusCode).json(result);
    } catch (error) {
      console.error("Failed to run git pull:", error);
      return res.status(500).json({ ok: false, error: "Failed to run git pull" });
    }
  });

  // Dir validation
  app.get("/api/validate-server-dir", async (req, res) => {
    try {
      const result = await pm2Manager.validateNewServer({
        root: req.query.root,
        serverPath: req.query.server_path,
        port: req.query.port,
      });
      return res.status(result.statusCode).json(result);
    } catch (error) {
      console.error("Validation error:", error);
      return res.status(500).json({ message: "Something went wrong", can_create: false });
    }
  });

  // Create new server with new ecosystem config
  app.post("/api/create-new-server-config", async (req, res) => {
    try {
      const body = req.body || {};
      const root_folder = body.root !== undefined ? body.root : req.query.root;
      const server_path = body.server_path !== undefined ? body.server_path : req.query.server_path;
      const port = body.port !== undefined ? body.port : req.query.port;

      const result = await pm2Manager.createServerWithNewConfig({
        root: root_folder,
        serverPath: server_path,
        port: port,
      });

      return res.status(result.statusCode).json(result);
    } catch (error) {
      console.error("Create new server config error:", error);
      return res.status(500).json({ ok: false, error: "Failed to create server" });
    }
  });

  // Create new server with existing ecosystem config
  app.post("/api/create-new-server", async (req, res) => {
    try {
      const body = req.body || {};
      const root_folder = body.root !== undefined ? body.root : req.query.root;
      const port = body.port !== undefined ? body.port : req.query.port;

      const result = await pm2Manager.createServerWithExistingConfig({
        root: root_folder,
        port: port,
      });

      return res.status(result.statusCode).json(result);
    } catch (error) {
      console.error("Create existing server error:", error);
      return res.status(500).json({ ok: false, error: "Failed to create server" });
    }
  });

  // Api to get the data from an ecosystem file
  app.get("/api/get-ecosystem-config-data", async (req, res) => {
    try {
      const result = await pm2Manager.inspectExistingEcosystem({
        fileLocation: req.query.file_location,
        overridePort: req.query.override_port,
      });
      return res.status(result.statusCode).json(result);
    } catch (error) {
      console.error("Failed to read ecosystem file:", error);
      return res.status(500).json({ error: "Something went wrong while reading the config.", can_create: false });
    }
  });

  // Api to change the port of an already running server
  app.post("/api/change-server-port", async (req, res) => {
    try {
      const body = req.body || {};
      const port = body.port !== undefined ? body.port : req.query.port;
      const root = body.root !== undefined ? body.root : req.query.root;
      const pm_id = body.id !== undefined ? body.id : req.query.id;

      const result = await pm2Manager.changeActiveServerPort({
        pmId: pm_id,
        port: port,
        root: root,
      });

      return res.status(result.statusCode).json(result);
    } catch (err) {
      console.error("Error changing server port:", err);
      return res.status(500).json({ ok: false, error: err.message || "Failed to change port" });
    }
  });

// SYSTEM INFORMATION ----------------------------------------------------------------------------------------------------

// Create cache varaibles to store the system information variables
let static_sysinfo = {};
let cached_sysinfo = {};

// Pair disk data from array
function PairDisks(diskData) {
    // Separate the raw data into two distinct arrays
    // Hardware has a 'name' property, partitions have an 'fs' property
    const hardware = diskData.filter(item => item.name);
    const partitions = diskData.filter(item => item.fs);
    
    const paired_drives = [];

    // Loop through each physical drive and find its matching partition
    hardware.forEach(drive => {
        let closest_partition = null;
        let smallest_difference = Infinity;

        partitions.forEach(partition => {
            // Calculate the size difference between the hardware and the partition
            const sizeDiff = Math.abs(drive.size - partition.size);
            
            // If this is the closest size match we've seen so far, save it
            if (sizeDiff < smallest_difference) {
                smallest_difference = sizeDiff;
                closest_partition = partition;
            }
        });

        // Push the matched pair into our final array
        paired_drives.push({
            name: drive.name,
            type: drive.type,
            mount_point: closest_partition.fs,
            total_size: drive.size,
            used_percent: closest_partition.use,
            available_space: closest_partition.available
        });
    });

    return paired_drives;
}

// Fetch static hardware data
async function initStaticData() {
  try {
    const system = await sysinfo.system();
    const bios = await sysinfo.bios();
    const os_info = await sysinfo.osInfo();
    const cpu = await sysinfo.cpu();
    const battery = await sysinfo.battery();

    static_sysinfo = {
      system: {
        manufacturer: system.manufacturer,
        model: system.model,
        bios_version: bios.version,
        bios_release_date: bios.releaseDate,
        os_platform: os_info.platform,
        os_distro: os_info.distro,
        os_build: os_info.build,
        os_kernel: os_info.kernel
      },
      cpu: {
        model: cpu.brand,
        cores: cpu.physicalCores,
        threads: cpu.cores,
        manufacturer: cpu.manufacturer,
      },
      battery: {
        has_battery: battery.hasBattery,
        max_capacity: battery.maxCapacity,
      }
    };
  } catch (error) {
    console.log(error);
  }
}

// Fetch dynamic data continuously
async function pollDynamicData() {
  try {
    const uptime = sysinfo.time().uptime;
    const cpu_temperature = await sysinfo.cpuTemperature();
    const cpu_load = await sysinfo.currentLoad();
    const memory = await sysinfo.mem();
    const battery = await sysinfo.battery();
    const graphics = await sysinfo.graphics();
    const processes = await sysinfo.processes();
    const all_disks = await sysinfo.diskLayout();
    const disk_sizes = await sysinfo.fsSize();
    const network = await sysinfo.networkInterfaces();
    const network_traffic = await sysinfo.networkStats();
    const wifi = await sysinfo.wifiNetworks();

    let disk_data = [];
    all_disks.forEach(disk => {
      const temp = {
          name: disk.name,
          size: disk.size,
          status: disk.smartStatus,
          temperature: disk.temperature,
          type: disk.type,
      };
      disk_data.push(temp);
    });

    disk_sizes.forEach(disk => {
      const temp = {
        available: disk.available,
        fs: disk.fs,
        size: disk.size,
        use: disk.use
      };
      disk_data.push(temp);
    });

    disk_data = PairDisks(disk_data);

    let gpu_data = [];
    graphics.controllers.forEach(gpu => {
      const temp = {
        temperature: gpu.temperatureGpu,
        model: gpu.model,
        power_draw: gpu.powerDraw,
        clock: gpu.clockCore,
        memory: gpu.clockMemory,
      };
      gpu_data.push(temp);
    });

    let network_data = [];
    network.forEach(data => {
      const temp = {
        ip4: data.ip4,
        type: data.type,
        speed: data.speed,
      };
      network_data.push(temp);
    });

    let wifi_data = [];
    wifi.forEach(data => {
      const temp = {
        ssid: data.ssid,
        signal_level: data.signalLevel,
        quality: data.quality,
      };
      wifi_data.push(temp);
    });

    let network_traffic_data= [];
    network_traffic.forEach(data => {
      if (data.iface !== "lo") {
        const temp = {
          interface: data.iface,
          download_speed: (data.rx_sec / 1024 / 1024).toFixed(2),
          upload_speed: (data.tx_sec / 1024 / 1024).toFixed(2),
          total_downloaded: (data.rx_bytes / 1073741824).toFixed(2),
          total_uploaded: (data.tx_bytes / 1073741824).toFixed(2)
        };
        network_traffic_data.push(temp);
      }
    });

    // Update the global cache
    cached_sysinfo = {
      uptime: uptime,
      cpu: {
        ...static_sysinfo.cpu,
        temp: cpu_temperature.main,
        load: cpu_load.currentLoad,
      },
      memory: {
        total_memory: memory.total,
        free_memory: memory.free,
        available_memory: memory.available,
        buffers_cache_memory: memory.buffcache,
      },
      battery: {
        ...static_sysinfo.battery,
        current_capacity: battery.currentCapacity,
        is_charging: battery.isCharging,
        percent: battery.percent,
        designed_capacity: battery.designedCapacity,
      },
      system: static_sysinfo.system,
      graphics: gpu_data,
      processes: processes.all,
      disks: disk_data,
      network: network_data,
      wifi: wifi_data,
      network_traffic: network_traffic_data,
    };

    // Restart the polling loop
    setTimeout(pollDynamicData, 2000);
  } catch (error) {
    console.log(error);
    // Keep loop alive if error occurs
    setTimeout(pollDynamicData, 5000);
  }
}

// Get system information
app.get("/api/sysinfo", (req, res) => {
  // Check if cache is ready
  if (Object.keys(cached_sysinfo).length === 0) {
    return res.status(503).json({ error: "Server warming up..." });
  }
  
  res.status(200).json(cached_sysinfo);
});

  // Initialize background workers when enabled
  if (options.enableSysinfo) {
    initStaticData().then(() => {
      pollDynamicData();
    });
  }

// MULTER & STORAGE EXPLORER ---------------------------------------------------------------------------------------------

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const resolved = storageManager.resolveStoragePath(req.query.root, req.query.dest);
    if (!resolved.valid) {
      const err = new Error(resolved.error);
      err.statusCode = resolved.statusCode || 403;
      return cb(err);
    }

    try {
      if (!fs.existsSync(resolved.fullPath)) {
        fs.mkdirSync(resolved.fullPath, { recursive: true });
      }
      cb(null, resolved.fullPath);
    } catch (mkdirErr) {
      mkdirErr.statusCode = 500;
      cb(mkdirErr);
    }
  },
  filename: function (req, file, cb) {
    const safeName = path.basename(file.originalname || "upload.bin");
    cb(null, safeName);
  },
});

const upload = multer({ storage: storage });

// Upload files (single or multiple, with optional .zip extraction)
app.post("/api/upload", upload.any(), (req, res) => {
  const result = storageManager.processUploadedFiles({
    rootId: req.query.root,
    destPath: req.query.dest,
    files: req.files,
    extractZip: req.query.extract_zip !== "false",
  });

  if (!result.ok) {
    return res.status(result.statusCode).json({ error: result.error });
  }

  return res.status(200).json(result);
});

app.get("/api/storage/roots", (req, res) => {
  const result = storageManager.listRoots();
  return res.status(result.statusCode).json(result);
});

app.get("/api/storage/list", (req, res) => {
  const showHidden = req.query.show_hidden === "true" || req.query.show_hidden === "1";
  const result = storageManager.listDirectory({
    rootId: req.query.root,
    relativePath: req.query.path,
    showHidden: showHidden,
  });
  return res.status(result.statusCode).json(result);
});

app.get("/api/storage/tree", (req, res) => {
  const showHidden = req.query.show_hidden === "true" || req.query.show_hidden === "1";
  const result = storageManager.getTreeChildren({
    rootId: req.query.root,
    relativePath: req.query.path,
    showHidden: showHidden,
  });
  return res.status(result.statusCode).json(result);
});

app.post("/api/storage/mkdir", (req, res) => {
  const body = req.body || {};
  const result = storageManager.createFolder({
    rootId: body.root !== undefined ? body.root : req.query.root,
    parentPath: body.parent_path !== undefined ? body.parent_path : req.query.parent_path,
    name: body.name,
  });
  return res.status(result.statusCode).json(result);
});

app.post("/api/storage/rename", (req, res) => {
  const body = req.body || {};
  const result = storageManager.renameEntry({
    rootId: body.root !== undefined ? body.root : req.query.root,
    relativePath: body.path,
    newName: body.new_name,
  });
  return res.status(result.statusCode).json(result);
});

app.delete("/api/storage/delete", (req, res) => {
  const body = req.body || {};
  const result = storageManager.deleteEntry({
    rootId: body.root !== undefined ? body.root : req.query.root,
    relativePath: body.path !== undefined ? body.path : req.query.path,
  });
  return res.status(result.statusCode).json(result);
});

app.get("/api/storage/download", (req, res) => {
  const result = storageManager.resolveDownloadFile({
    rootId: req.query.root,
    relativePath: req.query.path,
  });

  if (result.statusCode !== 200) {
    return res.status(result.statusCode).json({ error: result.error });
  }

  return res.download(result.fullPath, result.filename);
});

// Minecraft Servers & playit.gg -----------------------------------------------------------------------------------------
app.use("/api/mc", minecraftRouter);

// Cloudflare Tunnels ----------------------------------------------------------------------------------------------------
// Get all cloudflare tunnels
app.get("/api/get-cloudflare-tunnels", async (req, res) => {
  try {
    const result = await cloudflareManager.listTunnels();
    if (result.statusCode !== 200) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(200).json({ tunnels: result.tunnels, zones: result.zones });
  } catch (err) {
    console.error("Cloudflare fetch failed:", err);
    return res.status(500).json({ error: "Server error fetching tunnels" });
  }
});

// Get config of specific tunnel
app.get("/api/get-cloudflare-tunnel-config", async (req, res) => {
  try {
    const result = await cloudflareManager.getTunnelConfig(req.query.tunnel_id);
    if (result.statusCode !== 200) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(200).json({
      config: result.config,
      routes: result.routes,
      catch_all: result.catch_all,
      version: result.version,
      updated_at: result.updated_at,
    });
  } catch (err) {
    console.error("Error getting tunnel config:", err);
    return res.status(500).json({ error: err.message || "Error getting tunnel config" });
  }
});

// Add a public hostname route to a tunnel
app.post("/api/cloudflare/tunnels/:id/routes", async (req, res) => {
  try {
    const result = await cloudflareManager.addRoute(req.params.id, req.body || {});
    return res.status(result.statusCode).json(result);
  } catch (err) {
    console.error("Error adding tunnel route:", err);
    return res.status(500).json({ ok: false, error: err.message || "Failed to add route" });
  }
});

// Update an existing public hostname route on a tunnel
app.put("/api/cloudflare/tunnels/:id/routes/:index", async (req, res) => {
  try {
    const result = await cloudflareManager.updateRoute(req.params.id, req.params.index, req.body || {});
    return res.status(result.statusCode).json(result);
  } catch (err) {
    console.error("Error updating tunnel route:", err);
    return res.status(500).json({ ok: false, error: err.message || "Failed to update route" });
  }
});

// Delete a public hostname route from a tunnel
app.delete("/api/cloudflare/tunnels/:id/routes/:index", async (req, res) => {
  try {
    const result = await cloudflareManager.deleteRoute(req.params.id, req.params.index);
    return res.status(result.statusCode).json(result);
  } catch (err) {
    console.error("Error deleting tunnel route:", err);
    return res.status(500).json({ ok: false, error: err.message || "Failed to delete route" });
  }
});

// Reorder ingress routes on a tunnel
app.post("/api/cloudflare/tunnels/:id/routes/reorder", async (req, res) => {
  try {
    const body = req.body || {};
    const result = await cloudflareManager.reorderRoutes(req.params.id, body.from_index, body.to_index);
    return res.status(result.statusCode).json(result);
  } catch (err) {
    console.error("Error reordering tunnel routes:", err);
    return res.status(500).json({ ok: false, error: err.message || "Failed to reorder routes" });
  }
});

// Update catch-all fallback rule on a tunnel
app.put("/api/cloudflare/tunnels/:id/catch-all", async (req, res) => {
  try {
    const body = req.body || {};
    const result = await cloudflareManager.updateCatchAll(req.params.id, body.service);
    return res.status(result.statusCode).json(result);
  } catch (err) {
    console.error("Error updating catch-all rule:", err);
    return res.status(500).json({ ok: false, error: err.message || "Failed to update catch-all rule" });
  }
});

// Create a permanent cloudflare tunnel
app.post("/api/create-permanent-tunnel", async (req, res) => {
  try {
    const result = await cloudflareManager.createPermanentTunnel(req.body || {});
    return res.status(result.statusCode).json(result);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Delete a cloudflare tunnel
app.delete("/api/delete-tunnel", async (req, res) => {
  try {
    const tunnelId = (req.body && req.body.tunnel_id) || req.query.tunnel_id;
    const result = await cloudflareManager.deleteTunnel(tunnelId);
    if (result.statusCode !== 200) {
      return res.status(result.statusCode).json({
        error: result.error,
        details: result.details,
      });
    }
    return res.status(200).json(result);
  } catch (error) {
    console.error("Server Error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
});

// TEMP TUNNELS (NGROK) -------------------------------------------------------------------------------------------------
// Create an ngrok temp tunnel
app.post('/api/create-ngrok-tunnel', async (req, res) => {
    const { local_port, tunnel_id, domain} = req.body;
    
    if (!local_port) {
        return res.status(400).json({ error: "Missing local_port in request body" });
    }

    try {
        // Build the arguments you would normally type in CMD
        const args = ['http', local_port];
        
        if (domain) {
            args.push(`--domain=${domain}`);
        }

        // This executes: ngrok http {port} [--domain={domain}]
        const ngrok_cli = spawn('ngrok', args, {
            detached: true, // keep ngrok running even if Node.js restarts
            stdio: 'ignore' // This hides the visual terminal UI of ngrok
        });

        // Unreference the child process so it lives completely independently of backend
        ngrok_cli.unref(); 

        res.json({ 
            success: true, 
            message: `ngrok CLI started on port ${local_port}` 
        });

    } catch (error) {
        console.error("ngrok error:", error);
        res.status(500).json({ error: "Failed to start ngrok tunnel" });
    }
});

// Delete an ngrok temp tunnel
app.post('/api/delete-ngrok-tunnel', async (req, res) => {
    const { tunnel_id, session_id } = req.body;
    const api_key = process.env.NGROK_API_KEY;

    try {
        // Check if we own it locally via the SDK
        const listener = active_ngrok_tunnels.get(tunnel_id);
        
        if (listener) {
            // We created it here, so kill it with the SDK
            await listener.close();
            active_ngrok_tunnels.delete(tunnel_id);
            return res.json({ success: true, message: "Local SDK tunnel deleted." });
        }

        // If it's not in the Map, it must have been created via CMD or elsewhere.
        // api call on ngrok's servers to kill it
        const response = await fetch(`https://api.ngrok.com/tunnel_sessions/${session_id}/stop`, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${api_key}`,
                "ngrok-version": "2",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({}) 
        });

        if (!response.ok) {
            const error_details = await response.json();
            console.log("error details: ", error_details); 
            throw new Error(`ngrok API rejected the request: ${response.status}`);
        }

        res.json({ success: true, message: "Remote CMD tunnel deleted via API." });

    } catch (error) {
        console.error("Error closing ngrok tunnel:", error);
        res.status(500).json({ error: "Failed to close tunnel" });
    }
});

// Get all ngrok temp tunnels
app.get("/api/get-ngrok-tunnels", async (req, res) => {
    const api_key = process.env.NGROK_API_KEY;

    if (!api_key) {
        return res.status(500).json({ error: "Missing NGROK_API_KEY environment variable" });
    }

    try {
        const response = await fetch("https://api.ngrok.com/tunnels", {
            method: "GET",
            headers: {
                // Requests to the API must include an API key as a bearer token in the Authorization header.
                "Authorization": `Bearer ${api_key}`,
                "ngrok-version": "2",
                "Content-Type": "application/json"
            }
        });

        const data = await response.json();

        if (!response.ok) {
            console.error("ngrok API Error:", data);
            return res.status(response.status).json({ 
                error: "Failed to fetch ngrok tunnels", 
                details: data 
            });
        }

        // Return the array of tunnels to frontend
        res.status(200).json({ success: true, tunnels: data.tunnels });

    } catch (error) {
        console.error("Server Error fetching ngrok tunnels:", error);
        res.status(500).json({ error: "Internal server error" });
    }
});


// Prompting AI (Local llm-vault GGUF models via llama-server)

app.get("/api/helper/models", (req, res) => {
  const result = llamaManager.listModels();
  if (!result.ok) {
    return res.status(result.statusCode).json({ error: result.error, models: [] });
  }
  const textModels = result.models.map((m) => ({ ...m, kind: "text" }));
  const imageResult = imageManager.listModels();
  const imageModels = imageResult.ok ? imageResult.models : [];
  const models = [...textModels, ...imageModels].sort((a, b) => a.name.localeCompare(b.name));
  return res.status(200).json({
    models,
    active_model: result.active_model,
    default_model: result.default_model,
    context_size: result.context_size,
  });
});

app.post("/api/helper/default-model", (req, res) => {
  const body = req.body || {};
  const result = llamaManager.setDefaultModel(body.model);
  if (!result.ok) {
    return res.status(result.statusCode).json({ error: result.error });
  }
  return res.status(200).json({ default_model: result.default_model });
});

function initSseStream(res) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const abortController = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const writeEvent = (evt) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }
  };

  return { abortController, writeEvent };
}

app.post("/api/send-prompt", async (req, res) => {
  const body = req.body || {};
  const enableThinking = body.enable_thinking === true;
  const wantsStream = body.stream === true;

  if (!wantsStream) {
    const result = await llamaManager.sendPrompt({
      prompt: body.prompt,
      modelName: body.model,
      sessionId: body.session_id,
      enableThinking,
    });

    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(200).json({
      message: result.message,
      model: result.model,
      usage: result.usage || null,
      context_size: result.context_size,
    });
  }

  const { abortController, writeEvent } = initSseStream(res);

  const result = await llamaManager.sendPrompt({
    prompt: body.prompt,
    modelName: body.model,
    sessionId: body.session_id,
    enableThinking,
    onEvent: writeEvent,
    signal: abortController.signal,
  });

  if (!res.writableEnded) {
    if (!result.ok) {
      writeEvent({ type: "error", error: result.error });
    } else {
      writeEvent({
        type: "done",
        message: result.message,
        reasoning: result.reasoning || "",
        model: result.model,
        usage: result.usage || null,
        context_size: result.context_size,
      });
    }
    res.end();
  }
});

app.post("/api/helper/generate-image", async (req, res) => {
  const body = req.body || {};
  const wantsStream = body.stream === true;

  const opts = {
    prompt: body.prompt,
    negativePrompt: body.negative_prompt,
    modelName: body.model,
    width: body.width,
    height: body.height,
    steps: body.steps,
    cfgScale: body.cfg_scale,
  };

  if (!wantsStream) {
    const result = await imageManager.generateImage(opts);
    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    return res.status(200).json({ image: result.image });
  }

  const { abortController, writeEvent } = initSseStream(res);

  const result = await imageManager.generateImage({
    ...opts,
    onEvent: writeEvent,
    signal: abortController.signal,
  });

  if (!res.writableEnded) {
    if (!result.ok) {
      writeEvent({ type: "error", error: result.error });
    } else {
      writeEvent({ type: "done", image: result.image });
    }
    res.end();
  }
});

app.get("/api/helper/images", (_req, res) => {
  return res.status(200).json({ images: imageManager.listImages() });
});

app.get("/api/helper/images/:filename", (req, res) => {
  const resolved = imageManager.resolveImagePath(req.params.filename);
  if (!resolved.ok) {
    return res.status(resolved.statusCode).json({ error: resolved.error });
  }
  res.setHeader("Cache-Control", "public, max-age=3600");
  return res.sendFile(resolved.fullPath);
});

app.delete("/api/helper/images/:filename", (req, res) => {
  const result = imageManager.deleteImage(req.params.filename);
  if (!result.ok) {
    return res.status(result.statusCode).json({ error: result.error });
  }
  return res.status(200).json({ ok: true, deleted: result.deleted });
});

  app.use((err, req, res, next) => {
    if (err && err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    if (err && typeof err.message === "string" && err.message.startsWith("Access Denied")) {
      return res.status(403).json({ error: err.message });
    }
    res.status(500).json({ error: (err && err.message) || "Internal server error" });
  });

  return app;
}

/**
 * Connects to the PM2 daemon, starts sysinfo polling, and begins listening on SERVER_PORT.
 */
function startServer(portOverride) {
  const port = portOverride !== undefined ? portOverride : process.env.SERVER_PORT;
  const defaultPm2 = require("pm2");

  defaultPm2.connect(function (err) {
    if (err) {
      console.error("Critical: Failed to connect to PM2 daemon", err);
      process.exit(2);
    }
  });

  const app = createApp({
    pm2: defaultPm2,
    baseDir: os.homedir(),
    dashboardPort: port,
    dashboardPid: process.pid,
    enableSysinfo: true,
  });

  const server = app.listen(port, function () {
    console.log("Running server on port:", port);
  });

  const shutdownLlama = () => {
    const manager = app.locals && app.locals.llamaManager;
    const imgManager = app.locals && app.locals.imageManager;
    Promise.allSettled([
      manager ? manager.stopServer() : Promise.resolve(),
      imgManager ? imgManager.stopActive() : Promise.resolve(),
    ]).finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdownLlama);
  process.once("SIGTERM", shutdownLlama);

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  createApp: createApp,
  startServer: startServer,
};