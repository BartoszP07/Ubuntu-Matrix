// Load libraries
require("dotenv").config();
const express = require("express");
const path = require("path");
const fs = require("fs");
const sysinfo = require("systeminformation");
const multer = require("multer");
const adm_zip = require("adm-zip");
const cors = require("cors");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");
const ngrok = require("@ngrok/ngrok");
const defaultMinecraftRouter = require("./minecraft");
const { createPm2Manager } = require("./pm2-manager");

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

// MULTER (file manager) -------------------------------------------------------------------------------------------------

// Set up multer storage system
const storage = multer.diskStorage({
  // Set the destination for the file transfer
  destination: function(req, file, cb){
    let target_dir = req.query.dest;
    let final_path;
    if (target_dir){
      final_path = path.resolve(os.homedir(), target_dir);
    }
    else{
      final_path = path.resolve(os.homedir());
    } 

    if (!fs.existsSync(final_path)){
      fs.mkdirSync(final_path, { recursive: true });
    }

    cb(null, final_path);
  },
  // Set the name of the file
  filename: function(req, file, cb){
    cb(null, file.originalname);
  }
});

const upload = multer({ storage: storage });

// Upload file api
app.post("/api/upload", upload.single("file"), (req, res) => {
  if (!req.file){
    return res.status(400).send("No file to upload");
  }

  const file_path = req.file.path;
  const dest_folder = req.file.destination;

  if (req.file.mimetype == "application/zip" || req.file.originalname.endsWith(".zip")){
    try{
      const zip = new adm_zip(file_path);
      zip.extractAllTo(dest_folder, true);
      fs.unlinkSync(file_path);
      return res.json({ message: "Uploaded!" });
    }
    catch (err){
      return res.status(500).json({ error: "Failed to extract zip" });
    }
  }

  res.json({ message: "Transfer complete!", filename: req.file.filename });
});

// Minecraft Servers & playit.gg -----------------------------------------------------------------------------------------
app.use("/api/mc", minecraftRouter);

// Cloudflare Tunnels ----------------------------------------------------------------------------------------------------
// Get all cloudflare tunnels
app.get("/api/get-cloudflare-tunnels", async (req, res) => {
  // Get the account token and api key from the environment
  const account_id = process.env.CF_ACCOUNT_ID;
  const api_token = process.env.CF_API_TOKEN;

  try{
    // Call the cloudflare tunnel api
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account_id}/tunnels`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${api_token}`,
        "Content-Type": "application/json"
      }
    });

    // Get the data from the api call
    const data = await response.json();

    // Check if the fetch was ok
    if (data.success){
      res.status(200).json({ tunnels: data.result });
    }
    else{
      res.status(400).json({ error: data.errors });
    }
  }
  catch (err){
    console.error("Cloudflare fetch failed:", err);
    res.status(500).json({ error: "Server error fetching tunnels" });
  }

  

});

// Get config of specific tunnel
app.get("/api/get-cloudflare-tunnel-config", async (req, res) => {
  const tunnel_id = req.query.tunnel_id;
  const account_id = process.env.CF_ACCOUNT_ID;
  const api_token = process.env.CF_API_TOKEN;

  try{
    // Call the cloudflare api
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account_id}/cfd_tunnel/${tunnel_id}/configurations`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${api_token}`,
        "Content-Type": "application/json"
      }
    });

    const data = await response.json();

    if (data.success){
      res.status(200).json({ config: data.result });
    }
    else{
      res.status(400).json({ error: data.errors });
    }
  }
  catch (err){
    console.error("Error getting tunnel config:", err);
    res.status(500).json({ error: err });
  }
});

// Create a permenant cloudflare tunnel
app.post('/api/create-permanent-tunnel', async (req, res) => {
    const account_id = process.env.CF_ACCOUNT_ID;
    const api_token = process.env.CF_API_TOKEN;
    console.log(req.body);
    const { tunnel_name, local_port, public_domain } = req.body; 
    

    // Generate a 32-byte secret
    const tunnel_secret = crypto.randomBytes(32).toString('base64');

    try {
        // 2. Create the Tunnel
        const createRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account_id}/cfd_tunnel`, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${api_token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                name: tunnel_name,
                tunnel_secret: tunnel_secret
            })
        });
        const tunnel_data = await createRes.json();
        
        if (!tunnel_data.success) throw new Error(tunnel_data.errors[0].message);
        const tunnel_id = tunnel_data.result.id;

        // Apply the Configuration
        const config_res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account_id}/cfd_tunnel/${tunnel_id}/configurations`, {
            method: "PUT",
            headers: {
                "Authorization": `Bearer ${api_token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                config: {
                    ingress: [
                        {
                            hostname: public_domain,
                            service: `http://localhost:${local_port}`
                        },
                        { service: "http_status:404" } // The required catch-all rule
                    ]
                }
            })
        });

        // Construct the Token so you can actually run it
        const token_pay_load = Buffer.from(JSON.stringify({
            a: account_id,
            t: tunnel_id,
            s: tunnel_secret
        })).toString('base64');

        // Start the cloudflare connector
        const connector = spawn("cloudflared", [
          "tunnel",
          "run",
          "--token",
          token_pay_load
        ]);

        // Add to active tunnels map
        active_tunnels.set(tunnel_id, connector);

        res.json({ success: true, tunnel_id, token: token_pay_load });

    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// Delete a cloudflare tunnel
app.delete('/api/delete-tunnel', async (req, res) => {
    console.log(req.body);
    const { tunnel_id } = req.body;
    const account_id = process.env.CF_ACCOUNT_ID;
    const api_token = process.env.CF_API_TOKEN;

    if (!tunnel_id) {
        return res.status(400).json({ error: "Missing tunnel id" });
    }

    // Kill the local cloudflared process if it's running
    const connector_process = active_tunnels.get(tunnel_id);
    if (connector_process) {
        connector_process.kill();
        active_tunnels.delete(tunnel_id);
        console.log(`[${tunnel_id}] Local connector stopped.`);
    }

    try {
        // Make the DELETE fetch call to the Cloudflare API
        const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account_id}/cfd_tunnel/${tunnel_id}`, {
            method: "DELETE",
            headers: {
                "Authorization": `Bearer ${api_token}`,
                "Content-Type": "application/json"
            }
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            console.error("Cloudflare API Error:", data.errors);
            return res.status(500).json({ 
                error: "Failed to delete tunnel from Cloudflare", 
                details: data.errors 
            });
        }

        // Return success
        res.json({ success: true, message: "Tunnel successfully deleted from Cloudflare and local connector stopped." });

    } catch (error) {
        console.error("Server Error:", error);
        res.status(500).json({ error: "Internal server error" });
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


// Prompting ai

app.post("/api/send-prompt", (req, res) => {
  const user_prompt = req.body.prompt;
  const model = req.body.model;
  const session_id = req.body.session_id || "default_matrix_chat";
  
  let litellm_model;
  if (model === "gemini-3.5-flash-lite") {
    litellm_model = "gemini/gemini-3.5-flash-lite";
  }
  else{
    litellm_model = `ollama/${model}`;
  }

  const sgpt_path = path.join(os.homedir(), ".local", "bin", "sgpt");

  // Spawn the sgpt process
  const sgpt_process = spawn(sgpt_path, [
    "--no-cache",
    "--chat",
    session_id,
    "--model",
    litellm_model,
    user_prompt
  ]);

  sgpt_process.stdin.end();

  let ai_response = "";
  let error_out = "";

  // collect the data output
  sgpt_process.stdout.on("data", (chunk) => {
    ai_response += chunk.toString();
  });

  sgpt_process.stderr.on("data", (chunk) => {
    error_out += chunk.toString();
  });

  sgpt_process.on("close", (code) => {
    if (code !== 0){
      console.error("sgpt error:", error_out);
      return res.status(500).json({error: error_out || "sgpt failed"});
    }
    
    res.status(200).json({ message: ai_response.trim()});

  });

  sgpt_process.on("error", (err) => {
    console.error("Failed to start sgpt", err);
    res.status(500).json({ error: "Failed to start sgpt process" });
  });
});

  app.use((err, req, res, next) => {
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

  return app.listen(port, function () {
    console.log("Running server on port:", port);
  });
}

if (require.main === module) {
  startServer();
}

module.exports = {
  createApp: createApp,
  startServer: startServer,
};