const express = require("express");
const fs = require("fs");
const fs_promises = require("fs").promises;
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");

const router = express.Router();

const DATA_DIR = path.join(__dirname, "../data");
const REGISTRY_PATH = path.join(DATA_DIR, "minecraft-servers.json");

const JAVA_IMAGE = "itzg/minecraft-server";
const BEDROCK_IMAGE = "itzg/minecraft-bedrock-server";

const ALLOWED_JAVA_TYPES = ["PAPER", "VANILLA", "FABRIC", "PURPUR", "FORGE"];
const ALLOWED_GAMEMODES = ["survival", "creative", "adventure", "spectator"];
const ALLOWED_DIFFICULTIES = ["peaceful", "easy", "normal", "hard"];

// In-memory state for async container creation and playit.gg process
const creation_jobs = new Map();
let playit_process = null;
let playit_logs = [];
let playit_claim_url = null;
const MAX_PLAYIT_LOG_LINES = 150;

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function getDefaultMcBaseDir() {
  if (process.env.MC_DATA_DIR && process.env.MC_DATA_DIR.trim() !== "") {
    return process.env.MC_DATA_DIR.trim();
  }

  if (process.platform === "linux" && fs.existsSync("/mnt/hdd")) {
    return "/mnt/hdd/minecraft";
  }

  return path.join(os.homedir(), "minecraft-servers");
}

function ensureRegistryFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (!fs.existsSync(REGISTRY_PATH)) {
    const initial_data = { servers: [] };
    fs.writeFileSync(REGISTRY_PATH, JSON.stringify(initial_data, null, 2), "utf8");
  }
}

function readRegistry() {
  ensureRegistryFile();
  try {
    const raw = fs.readFileSync(REGISTRY_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.servers)) {
      return { servers: [] };
    }
    return parsed;
  } catch (err) {
    console.error("Failed to read Minecraft registry:", err);
    return { servers: [] };
  }
}

function writeRegistry(data) {
  ensureRegistryFile();
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(data, null, 2), "utf8");
}

function slugifyName(name) {
  const cleaned = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "server";
}

function execFileAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 15000, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        return reject(error);
      }
      resolve({ stdout: stdout || "", stderr: stderr || "" });
    });
  });
}

function appendPlayitLog(chunk) {
  const text = chunk.toString("utf8");
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    playit_logs.push({
      time: new Date().toISOString(),
      line: trimmed,
    });

    if (playit_logs.length > MAX_PLAYIT_LOG_LINES) {
      playit_logs.shift();
    }

    const claim_match = trimmed.match(/https:\/\/playit\.gg\/claim\/[A-Za-z0-9_-]+/);
    if (claim_match) {
      playit_claim_url = claim_match[0];
    }
  }
}

async function checkDockerHealth() {
  try {
    const { stdout } = await execFileAsync("docker", ["info", "--format", "{{.ServerVersion}}"], {
      timeout: 5000,
    });
    return {
      installed: true,
      running: true,
      version: stdout.trim(),
      error: null,
    };
  } catch (err) {
    const msg = (err.stderr || err.message || "").trim();
    const not_found = err.code === "ENOENT";
    return {
      installed: !not_found,
      running: false,
      version: null,
      error: not_found
        ? "Docker is not installed on this host."
        : msg || "Docker daemon is not reachable (check permissions or service status).",
    };
  }
}

async function checkPlayitBinary() {
  const check_cmd = process.platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await execFileAsync(check_cmd, ["playit"], { timeout: 3000 });
    return {
      installed: true,
      path: stdout.split(/\r?\n/)[0].trim(),
    };
  } catch (_err) {
    return {
      installed: false,
      path: null,
    };
  }
}

async function checkPlayitRunning() {
  if (playit_process && playit_process.exitCode === null && !playit_process.killed) {
    return {
      running: true,
      managed: true,
      pid: playit_process.pid,
    };
  }

  if (process.platform === "linux") {
    for (const proc_name of ["playit", "playitd"]) {
      try {
        const { stdout } = await execFileAsync("pgrep", ["-x", proc_name], { timeout: 3000 });
        const pid = parseInt(stdout.trim().split(/\r?\n/)[0], 10);
        if (!Number.isNaN(pid)) {
          return {
            running: true,
            managed: false,
            pid: pid,
          };
        }
      } catch (_err) {
        // pgrep exits 1 when not running
      }
    }

    try {
      const { stdout } = await execFileAsync("systemctl", ["is-active", "playit"], { timeout: 3000 });
      if (stdout.trim() === "active") {
        return {
          running: true,
          managed: false,
          pid: null,
        };
      }
    } catch (_err) {
      // service not active or systemd unavailable
    }
  }

  return {
    running: false,
    managed: false,
    pid: null,
  };
}

async function inspectContainer(container_name) {
  try {
    const { stdout } = await execFileAsync("docker", ["inspect", container_name], {
      timeout: 5000,
    });
    const parsed = JSON.parse(stdout);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    return parsed[0];
  } catch (_err) {
    return null;
  }
}

async function getRunningContainerStats(container_names) {
  const stats_map = new Map();
  if (!container_names || container_names.length === 0) {
    return stats_map;
  }

  try {
    const args = [
      "stats",
      "--no-stream",
      "--format",
      "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}",
      ...container_names,
    ];
    const { stdout } = await execFileAsync("docker", args, { timeout: 6000 });
    const lines = stdout.trim().split(/\r?\n/);

    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      const parts = line.split("\t");
      if (parts.length >= 3) {
        stats_map.set(parts[0].trim(), {
          cpu: parts[1].trim(),
          memory: parts[2].trim(),
        });
      }
    }
  } catch (_err) {
    // Stats are best-effort
  }

  return stats_map;
}

function mapDockerStateToStatus(inspect_data, job) {
  if (job) {
    if (job.status === "creating") {
      return "launching";
    }
    if (job.status === "error") {
      return "errored";
    }
  }

  if (!inspect_data || !inspect_data.State) {
    return "stopped";
  }

  const state = inspect_data.State;
  if (state.Running) {
    if (state.Health && state.Health.Status === "starting") {
      return "launching";
    }
    return "online";
  }

  if (state.Restarting) {
    return "launching";
  }

  if (state.ExitCode && state.ExitCode !== 0 && state.Status === "exited") {
    return "errored";
  }

  return "stopped";
}

function parsePropertiesFile(content) {
  const props = {};
  const lines = content.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq_index = trimmed.indexOf("=");
    if (eq_index === -1) {
      continue;
    }
    const key = trimmed.slice(0, eq_index).trim();
    const value = trimmed.slice(eq_index + 1).trim();
    props[key] = value;
  }

  return props;
}

function updatePropertiesContent(existing_content, updates) {
  const lines = existing_content.split(/\r?\n/);
  const seen_keys = new Set();

  const updated_lines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      return line;
    }

    const eq_index = line.indexOf("=");
    if (eq_index === -1) {
      return line;
    }

    const key = line.slice(0, eq_index).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      seen_keys.add(key);
      return `${key}=${updates[key]}`;
    }

    return line;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen_keys.has(key)) {
      updated_lines.push(`${key}=${value}`);
    }
  }

  return updated_lines.join("\n");
}

function buildDockerRunArgs(server) {
  const args = ["run", "-d", "--name", server.containerName, "--restart", "no"];

  if (server.edition === "java") {
    const mem_limit_mb = Number(server.memoryMb) + 512;
    args.push(
      "-p",
      `${server.port}:25565/tcp`,
      "-v",
      `${server.dataDir}:/data`,
      "--memory",
      `${mem_limit_mb}m`,
      "-e",
      "EULA=TRUE",
      "-e",
      `TYPE=${server.software}`,
      "-e",
      `VERSION=${server.version}`,
      "-e",
      `MEMORY=${server.memoryMb}M`,
      "-e",
      "ENABLE_RCON=true",
      "-e",
      `MOTD=${server.motd || server.name}`,
      "-e",
      `MODE=${server.gamemode || "survival"}`,
      "-e",
      `DIFFICULTY=${server.difficulty || "normal"}`,
      "-e",
      `MAX_PLAYERS=${server.maxPlayers || 20}`,
      JAVA_IMAGE
    );
  } else {
    args.push(
      "-i",
      "--network",
      "host",
      "-v",
      `${server.dataDir}:/data`,
      "--memory",
      `${server.memoryMb}m`,
      "-e",
      "EULA=TRUE",
      "-e",
      `VERSION=${server.version}`,
      "-e",
      `SERVER_NAME=${server.motd || server.name}`,
      "-e",
      `SERVER_PORT=${server.port}`,
      "-e",
      `SERVER_UDP_PORTS=${server.port}`,
      "-e",
      `GAMEMODE=${server.gamemode || "survival"}`,
      "-e",
      `DIFFICULTY=${server.difficulty || "normal"}`,
      "-e",
      `MAX_PLAYERS=${server.maxPlayers || 10}`,
      BEDROCK_IMAGE
    );
  }

  return args;
}

// -----------------------------------------------------------------------------
// Health & Environment
// -----------------------------------------------------------------------------

router.get("/health", async (req, res) => {
  const [docker, playit_bin, playit_state] = await Promise.all([
    checkDockerHealth(),
    checkPlayitBinary(),
    checkPlayitRunning(),
  ]);

  res.status(200).json({
    docker: docker,
    playit: {
      installed: playit_bin.installed,
      binaryPath: playit_bin.path,
      running: playit_state.running,
      managed: playit_state.managed,
      pid: playit_state.pid,
      claimUrl: playit_claim_url,
      secretConfigured: Boolean(process.env.PLAYIT_SECRET),
    },
    defaultDataDir: getDefaultMcBaseDir(),
  });
});

// -----------------------------------------------------------------------------
// Minecraft Server CRUD & Lifecycle
// -----------------------------------------------------------------------------

router.get("/servers", async (req, res) => {
  try {
    const registry = readRegistry();
    const servers = registry.servers;

    const inspect_results = await Promise.all(
      servers.map((server) => inspectContainer(server.containerName))
    );

    const running_names = [];
    for (let i = 0; i < servers.length; i++) {
      if (inspect_results[i] && inspect_results[i].State && inspect_results[i].State.Running) {
        running_names.push(servers[i].containerName);
      }
    }

    const stats_map = await getRunningContainerStats(running_names);

    const enriched = servers.map((server, index) => {
      const inspect_data = inspect_results[index];
      const job = creation_jobs.get(server.id) || null;
      const status = mapDockerStateToStatus(inspect_data, job);
      const stats = stats_map.get(server.containerName) || { cpu: "0%", memory: "0 MiB" };

      let started_at = null;
      if (inspect_data && inspect_data.State && inspect_data.State.Running) {
        started_at = inspect_data.State.StartedAt;
      }

      return {
        ...server,
        status: status,
        jobMessage: job ? job.message : null,
        cpu: stats.cpu,
        memoryUsage: stats.memory,
        startedAt: started_at,
        containerExists: Boolean(inspect_data),
      };
    });

    res.status(200).json({ servers: enriched });
  } catch (err) {
    console.error("Failed to list Minecraft servers:", err);
    res.status(500).json({ error: "Failed to fetch Minecraft servers." });
  }
});

router.post("/servers", async (req, res) => {
  try {
    const {
      name,
      edition,
      software,
      version,
      port,
      memoryMb,
      motd,
      gamemode,
      difficulty,
      maxPlayers,
      playitAddress,
      eulaAccepted,
    } = req.body || {};

    const clean_name = String(name || "").trim();
    if (!clean_name || clean_name.length > 48) {
      return res.status(400).json({ error: "Provide a server name (1-48 characters)." });
    }

    if (edition !== "java" && edition !== "bedrock") {
      return res.status(400).json({ error: "Edition must be 'java' or 'bedrock'." });
    }

    if (!eulaAccepted) {
      return res.status(400).json({ error: "You must accept the Minecraft EULA to create a server." });
    }

    const parsed_port = Number(port || (edition === "java" ? 25565 : 19132));
    if (!Number.isInteger(parsed_port) || parsed_port < 1024 || parsed_port > 65535) {
      return res.status(400).json({ error: "Port must be an integer between 1024 and 65535." });
    }

    const parsed_memory = Number(memoryMb || (edition === "java" ? 2048 : 1024));
    if (!Number.isInteger(parsed_memory) || parsed_memory < 512 || parsed_memory > 16384) {
      return res.status(400).json({ error: "Memory must be between 512 MB and 16384 MB." });
    }

    const clean_software =
      edition === "java"
        ? String(software || "PAPER").toUpperCase()
        : "BEDROCK";

    if (edition === "java" && !ALLOWED_JAVA_TYPES.includes(clean_software)) {
      return res.status(400).json({ error: `Unsupported Java software type: ${clean_software}` });
    }

    const clean_version = String(version || "LATEST").trim() || "LATEST";
    const clean_gamemode = ALLOWED_GAMEMODES.includes(gamemode) ? gamemode : "survival";
    const clean_difficulty = ALLOWED_DIFFICULTIES.includes(difficulty) ? difficulty : "normal";
    const parsed_max_players = Math.min(Math.max(Number(maxPlayers) || 10, 1), 100);

    const docker_health = await checkDockerHealth();
    if (!docker_health.running) {
      return res.status(503).json({
        error: docker_health.error || "Docker is not available on this server.",
      });
    }

    const registry = readRegistry();
    const port_conflict = registry.servers.find(
      (s) => s.edition === edition && Number(s.port) === parsed_port
    );
    if (port_conflict) {
      return res.status(409).json({
        error: `Port ${parsed_port} is already assigned to ${edition} server "${port_conflict.name}".`,
      });
    }

    const id = `mc-${crypto.randomBytes(4).toString("hex")}`;
    const folder_name = `${slugifyName(clean_name)}-${id.slice(-4)}`;
    const data_dir = path.join(getDefaultMcBaseDir(), folder_name);

    await fs_promises.mkdir(data_dir, { recursive: true });

    const new_server = {
      id: id,
      name: clean_name,
      edition: edition,
      software: clean_software,
      version: clean_version,
      port: parsed_port,
      protocol: edition === "java" ? "TCP" : "UDP",
      memoryMb: parsed_memory,
      motd: String(motd || clean_name).trim(),
      gamemode: clean_gamemode,
      difficulty: clean_difficulty,
      maxPlayers: parsed_max_players,
      playitAddress: String(playitAddress || "").trim(),
      dataDir: data_dir,
      containerName: `um-${id}`,
      createdAt: new Date().toISOString(),
    };

    registry.servers.push(new_server);
    writeRegistry(registry);

    // Launch container asynchronously so first-time image pull does not time out HTTP
    creation_jobs.set(id, {
      status: "creating",
      message: "Pulling Docker image and starting container...",
    });

    const docker_args = buildDockerRunArgs(new_server);
    const child = spawn("docker", docker_args);

    let stderr_output = "";
    child.stderr.on("data", (chunk) => {
      stderr_output += chunk.toString("utf8");
    });

    child.on("close", (code) => {
      if (code === 0) {
        creation_jobs.delete(id);
      } else {
        creation_jobs.set(id, {
          status: "error",
          message: stderr_output.trim() || `docker run exited with code ${code}`,
        });
      }
    });

    child.on("error", (err) => {
      creation_jobs.set(id, {
        status: "error",
        message: err.message,
      });
    });

    res.status(202).json({
      message: "Creating and starting Minecraft server...",
      server: new_server,
    });
  } catch (err) {
    console.error("Failed to create Minecraft server:", err);
    res.status(500).json({ error: err.message || "Failed to create server." });
  }
});

router.patch("/servers/:id", (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  if (typeof req.body.playitAddress === "string") {
    server.playitAddress = req.body.playitAddress.trim();
  }

  if (typeof req.body.name === "string" && req.body.name.trim() !== "") {
    server.name = req.body.name.trim().slice(0, 48);
  }

  writeRegistry(registry);
  res.status(200).json({ server: server });
});

router.post("/servers/:id/start", async (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  try {
    const inspect_data = await inspectContainer(server.containerName);

    if (!inspect_data) {
      // Recreate container from saved config & existing world volume
      creation_jobs.set(server.id, {
        status: "creating",
        message: "Recreating container from existing world data...",
      });

      const docker_args = buildDockerRunArgs(server);
      const child = spawn("docker", docker_args);
      let err_text = "";
      child.stderr.on("data", (chunk) => {
        err_text += chunk.toString("utf8");
      });
      child.on("close", (code) => {
        if (code === 0) {
          creation_jobs.delete(server.id);
        } else {
          creation_jobs.set(server.id, {
            status: "error",
            message: err_text.trim() || `docker run exited with code ${code}`,
          });
        }
      });

      return res.status(202).json({ message: "Recreating and starting server..." });
    }

    await execFileAsync("docker", ["start", server.containerName], { timeout: 15000 });
    creation_jobs.delete(server.id);
    res.status(200).json({ message: "Server started." });
  } catch (err) {
    console.error("Failed to start Minecraft server:", err);
    res.status(500).json({ error: (err.stderr || err.message || "Failed to start server.").trim() });
  }
});

router.post("/servers/:id/stop", async (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  try {
    // 30s grace period lets itzg flush chunks and run graceful stop
    await execFileAsync("docker", ["stop", "-t", "30", server.containerName], { timeout: 40000 });
    res.status(200).json({ message: "Server stopped gracefully." });
  } catch (err) {
    console.error("Failed to stop Minecraft server:", err);
    res.status(500).json({ error: (err.stderr || err.message || "Failed to stop server.").trim() });
  }
});

router.post("/servers/:id/restart", async (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  try {
    await execFileAsync("docker", ["restart", "-t", "30", server.containerName], { timeout: 45000 });
    res.status(200).json({ message: "Server restarted." });
  } catch (err) {
    console.error("Failed to restart Minecraft server:", err);
    res.status(500).json({ error: (err.stderr || err.message || "Failed to restart server.").trim() });
  }
});

router.delete("/servers/:id", async (req, res) => {
  const registry = readRegistry();
  const index = registry.servers.findIndex((s) => s.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  const server = registry.servers[index];
  const delete_files = req.query.deleteFiles === "true";

  try {
    try {
      await execFileAsync("docker", ["stop", "-t", "20", server.containerName], { timeout: 25000 });
    } catch (_stop_err) {
      // Container may already be stopped or missing
    }

    try {
      await execFileAsync("docker", ["rm", "-f", server.containerName], { timeout: 10000 });
    } catch (_rm_err) {
      // Container may not exist
    }

    if (delete_files && server.dataDir && fs.existsSync(server.dataDir)) {
      await fs_promises.rm(server.dataDir, { recursive: true, force: true });
    }

    registry.servers.splice(index, 1);
    writeRegistry(registry);
    creation_jobs.delete(server.id);

    res.status(200).json({
      message: delete_files
        ? "Server container and world files deleted."
        : "Server container removed (world files preserved on disk).",
    });
  } catch (err) {
    console.error("Failed to delete Minecraft server:", err);
    res.status(500).json({ error: err.message || "Failed to delete server." });
  }
});

// -----------------------------------------------------------------------------
// Console Logs (Snapshot & SSE Stream) and Commands
// -----------------------------------------------------------------------------

router.get("/servers/:id/logs", async (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  const tail = Math.min(Math.max(parseInt(req.query.tail, 10) || 120, 10), 500);

  try {
    const { stdout, stderr } = await execFileAsync(
      "docker",
      ["logs", "--tail", String(tail), server.containerName],
      { timeout: 8000, maxBuffer: 2 * 1024 * 1024 }
    );
    const combined = [stdout, stderr].filter(Boolean).join("\n");
    res.status(200).json({ logs: combined });
  } catch (err) {
    res.status(500).json({ error: (err.stderr || err.message || "Could not read logs.").trim() });
  }
});

router.get("/servers/:id/logs/stream", (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const log_child = spawn("docker", ["logs", "-f", "--tail", "100", server.containerName]);

  const sendChunk = (chunk) => {
    const lines = chunk.toString("utf8").split(/\r?\n/);
    for (const line of lines) {
      if (line.length > 0) {
        res.write(`data: ${JSON.stringify({ line: line })}\n\n`);
      }
    }
  };

  log_child.stdout.on("data", sendChunk);
  log_child.stderr.on("data", sendChunk);

  log_child.on("close", () => {
    if (!res.writableEnded) {
      res.write(`event: end\ndata: ${JSON.stringify({ message: "Log stream closed." })}\n\n`);
      res.end();
    }
  });

  log_child.on("error", (err) => {
    if (!res.writableEnded) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
      res.end();
    }
  });

  req.on("close", () => {
    if (!log_child.killed) {
      log_child.kill();
    }
  });
});

router.post("/servers/:id/command", async (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  const raw_command = String((req.body && req.body.command) || "").trim();
  if (!raw_command) {
    return res.status(400).json({ error: "Command cannot be empty." });
  }

  // Strip optional leading slash for convenience
  const command = raw_command.startsWith("/") ? raw_command.slice(1) : raw_command;

  try {
    const exec_args =
      server.edition === "java"
        ? ["exec", server.containerName, "rcon-cli", command]
        : ["exec", server.containerName, "send-command", command];

    const { stdout, stderr } = await execFileAsync("docker", exec_args, { timeout: 10000 });
    res.status(200).json({
      output: (stdout || stderr || "Command sent.").trim(),
    });
  } catch (err) {
    console.error("Failed to run Minecraft console command:", err);
    res.status(500).json({
      error: (err.stderr || err.message || "Failed to send command. Is the server online?").trim(),
    });
  }
});

// -----------------------------------------------------------------------------
// server.properties Editor
// -----------------------------------------------------------------------------

router.get("/servers/:id/properties", async (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  const props_path = path.join(server.dataDir, "server.properties");
  if (!fs.existsSync(props_path)) {
    return res.status(404).json({
      error: "server.properties has not been generated yet. Start the server once first.",
    });
  }

  try {
    const content = await fs_promises.readFile(props_path, "utf8");
    const parsed = parsePropertiesFile(content);
    res.status(200).json({ properties: parsed, raw: content });
  } catch (err) {
    res.status(500).json({ error: "Failed to read server.properties." });
  }
});

router.put("/servers/:id/properties", async (req, res) => {
  const registry = readRegistry();
  const server = registry.servers.find((s) => s.id === req.params.id);

  if (!server) {
    return res.status(404).json({ error: "Minecraft server not found." });
  }

  const updates = req.body && req.body.properties;
  if (!updates || typeof updates !== "object") {
    return res.status(400).json({ error: "Missing properties object." });
  }

  const props_path = path.join(server.dataDir, "server.properties");
  if (!fs.existsSync(props_path)) {
    return res.status(404).json({
      error: "server.properties does not exist yet. Start the server once first.",
    });
  }

  try {
    const existing = await fs_promises.readFile(props_path, "utf8");
    const updated = updatePropertiesContent(existing, updates);
    await fs_promises.writeFile(props_path, updated, "utf8");
    res.status(200).json({
      message: "Saved server.properties. Restart the server to apply changes.",
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to save server.properties." });
  }
});

// -----------------------------------------------------------------------------
// playit.gg Tunnel Agent Control
// -----------------------------------------------------------------------------

router.get("/playit/status", async (req, res) => {
  const [binary, state] = await Promise.all([checkPlayitBinary(), checkPlayitRunning()]);

  let logs = playit_logs.slice(-50);
  if (logs.length === 0 && !state.managed && fs.existsSync("/var/log/playit/playit.log")) {
    try {
      const raw = fs.readFileSync("/var/log/playit/playit.log", "utf8");
      logs = raw
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "")
        .slice(-50)
        .map((line) => ({ time: null, line: line }));
    } catch (_err) {
      // Ignore log read errors
    }
  }

  res.status(200).json({
    installed: binary.installed,
    binaryPath: binary.path,
    running: state.running,
    managed: state.managed,
    pid: state.pid,
    claimUrl: playit_claim_url,
    secretConfigured: Boolean(process.env.PLAYIT_SECRET),
    logs: logs,
  });
});

router.post("/playit/start", async (req, res) => {
  const binary = await checkPlayitBinary();
  if (!binary.installed) {
    return res.status(404).json({
      error: "playit binary not found in PATH. Install playit on your Ubuntu server first.",
    });
  }

  const current = await checkPlayitRunning();
  if (current.running) {
    return res.status(200).json({
      message: "playit.gg agent is already running.",
      pid: current.pid,
      claimUrl: playit_claim_url,
    });
  }

  try {
    const args = [];
    if (process.env.PLAYIT_SECRET && process.env.PLAYIT_SECRET.trim() !== "") {
      args.push("--secret", process.env.PLAYIT_SECRET.trim());
    }

    playit_claim_url = null;
    playit_logs = [];

    const child = spawn("playit", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    playit_process = child;

    child.stdout.on("data", appendPlayitLog);
    child.stderr.on("data", appendPlayitLog);

    child.on("close", (code) => {
      appendPlayitLog(Buffer.from(`playit exited with code ${code}\n`));
      if (playit_process === child) {
        playit_process = null;
      }
    });

    child.on("error", (err) => {
      appendPlayitLog(Buffer.from(`playit error: ${err.message}\n`));
      if (playit_process === child) {
        playit_process = null;
      }
    });

    res.status(200).json({
      message: "playit.gg agent started.",
      pid: child.pid,
    });
  } catch (err) {
    console.error("Failed to start playit.gg agent:", err);
    res.status(500).json({ error: err.message || "Failed to start playit.gg agent." });
  }
});

router.post("/playit/stop", async (req, res) => {
  if (playit_process && playit_process.exitCode === null && !playit_process.killed) {
    playit_process.kill("SIGTERM");
    playit_process = null;
    return res.status(200).json({ message: "playit.gg agent stopped." });
  }

  const current = await checkPlayitRunning();
  if (current.running && !current.managed) {
    return res.status(409).json({
      error:
        "playit is running as an external/systemd service (not started by Ubuntu Matrix). Stop it with: sudo systemctl stop playit",
    });
  }

  res.status(200).json({ message: "playit.gg agent is already stopped." });
});

module.exports = router;
