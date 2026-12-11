const fs = require("fs");
const fsPromises = require("fs").promises;
const path = require("path");
const os = require("os");
const { execFile: defaultExecFile } = require("child_process");

const PORT_ENV_KEYS = ["SERVER_PORT", "PUBLIC_PORT", "PORT", "APP_PORT", "HTTP_PORT"];

/**
 * Validates and parses a TCP port string or number in the range 1001-65535.
 */
function parsePort(value) {
  if (value === undefined || value === null) {
    return { valid: false, port: null, error: "Port is required" };
  }

  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, port: null, error: "Port must be a whole number between 1001 and 65535" };
  }

  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1001 || port > 65535) {
    return { valid: false, port: null, error: "Port must be between 1001 and 65535" };
  }

  return { valid: true, port: port, error: null };
}

/**
 * Resolves a user-supplied relative folder or file path safely within baseDir.
 */
function resolveSafePath(baseDir, relativeInput) {
  if (typeof relativeInput !== "string") {
    return { valid: false, fullPath: null, normalizedRelative: "", error: "Path is required" };
  }

  let trimmed = relativeInput.trim();
  if (!trimmed) {
    return { valid: false, fullPath: null, normalizedRelative: "", error: "Path is required" };
  }

  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    trimmed = trimmed.slice(2);
  }

  if (!trimmed) {
    return { valid: false, fullPath: null, normalizedRelative: "", error: "Path cannot be empty" };
  }

  if (path.isAbsolute(trimmed)) {
    return { valid: false, fullPath: null, normalizedRelative: "", error: "Path must be relative to the home directory" };
  }

  const resolvedBase = path.resolve(baseDir);
  const fullPath = path.resolve(resolvedBase, trimmed);
  const rel = path.relative(resolvedBase, fullPath);

  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { valid: false, fullPath: null, normalizedRelative: "", error: "Path cannot escape the base directory" };
  }

  return {
    valid: true,
    fullPath: fullPath,
    normalizedRelative: rel,
    error: null,
  };
}

/**
 * Extracts a numeric port from a socket address such as "127.0.0.1:5000", "*:2000", or "[::]:3004".
 */
function parseAddressPort(addressToken) {
  if (!addressToken || typeof addressToken !== "string") {
    return null;
  }

  const lastColon = addressToken.lastIndexOf(":");
  if (lastColon === -1) {
    return null;
  }

  const portPart = addressToken.slice(lastColon + 1).trim();
  if (!/^\d+$/.test(portPart)) {
    return null;
  }

  const port = Number(portPart);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  return port;
}

/**
 * Adds a port to a PID->ports Set map and the global listening ports Set.
 */
function recordPidPort(pidToPortsSet, allListeningPorts, pid, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return;
  }

  allListeningPorts.add(port);

  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }

  if (!pidToPortsSet.has(pid)) {
    pidToPortsSet.set(pid, new Set());
  }
  pidToPortsSet.get(pid).add(port);
}

/**
 * Converts a Map<number, Set<number>> into Map<number, number[]> sorted ascending.
 */
function finalizePidPortMap(pidToPortsSet) {
  const result = new Map();
  for (const [pid, portsSet] of pidToPortsSet.entries()) {
    const sorted = Array.from(portsSet).sort(function (a, b) {
      return a - b;
    });
    result.set(pid, sorted);
  }
  return result;
}

/**
 * Parses `ss -tlpn` output into PID -> sorted port list and all listening ports.
 */
function parseSsOutput(stdout) {
  const pidToPortsSet = new Map();
  const allListeningPorts = new Set();

  if (typeof stdout !== "string" || !stdout.trim()) {
    return { pidToPorts: new Map(), allListeningPorts: allListeningPorts };
  }

  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("State") || line.startsWith("Netid")) {
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length < 4) {
      continue;
    }

    let localAddress = null;
    if (parts[0] === "LISTEN") {
      localAddress = parts[3];
    } else if (parts[1] === "LISTEN" && parts.length >= 5) {
      localAddress = parts[4];
    } else {
      continue;
    }

    const port = parseAddressPort(localAddress);
    if (port === null) {
      continue;
    }

    allListeningPorts.add(port);

    const pidMatches = line.matchAll(/pid=(\d+)/g);
    for (const match of pidMatches) {
      const pid = Number(match[1]);
      recordPidPort(pidToPortsSet, allListeningPorts, pid, port);
    }
  }

  return {
    pidToPorts: finalizePidPortMap(pidToPortsSet),
    allListeningPorts: allListeningPorts,
  };
}

/**
 * Parses Windows `netstat -ano -p TCP` LISTENING rows into PID -> sorted port list and all listening ports.
 */
function parseNetstatOutput(stdout) {
  const pidToPortsSet = new Map();
  const allListeningPorts = new Set();

  if (typeof stdout !== "string" || !stdout.trim()) {
    return { pidToPorts: new Map(), allListeningPorts: allListeningPorts };
  }

  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || !line.toUpperCase().startsWith("TCP")) {
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length < 5) {
      continue;
    }

    const state = parts[3].toUpperCase();
    if (state !== "LISTENING") {
      continue;
    }

    const port = parseAddressPort(parts[1]);
    const pid = Number(parts[4]);
    if (port !== null) {
      recordPidPort(pidToPortsSet, allListeningPorts, pid, port);
    }
  }

  return {
    pidToPorts: finalizePidPortMap(pidToPortsSet),
    allListeningPorts: allListeningPorts,
  };
}

/**
 * Parses `ps -eo pid=,ppid=` output into parent PID -> child PIDs map.
 */
function parsePsTreeOutput(stdout) {
  const parentToChildren = new Map();

  if (typeof stdout !== "string" || !stdout.trim()) {
    return parentToChildren;
  }

  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length < 2) {
      continue;
    }

    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ppid) || ppid < 0) {
      continue;
    }

    if (!parentToChildren.has(ppid)) {
      parentToChildren.set(ppid, []);
    }
    parentToChildren.get(ppid).push(pid);
  }

  return parentToChildren;
}

/**
 * Returns rootPid and all descendant PIDs using cycle-safe BFS.
 */
function collectDescendantPids(rootPid, parentToChildren) {
  const pidNum = Number(rootPid);
  if (!Number.isInteger(pidNum) || pidNum <= 0) {
    return [];
  }

  const visited = new Set([pidNum]);
  const queue = [pidNum];

  while (queue.length > 0) {
    const current = queue.shift();
    const children = parentToChildren ? parentToChildren.get(current) : null;
    if (!children || children.length === 0) {
      continue;
    }

    for (let i = 0; i < children.length; i += 1) {
      const childPid = children[i];
      if (!visited.has(childPid)) {
        visited.add(childPid);
        queue.push(childPid);
      }
    }
  }

  return Array.from(visited);
}

/**
 * Normalizes PM2 args into an array of string tokens.
 */
function normalizeArgsList(args) {
  if (Array.isArray(args)) {
    return args.map(function (item) {
      return String(item);
    });
  }

  if (typeof args === "string" && args.trim().length > 0) {
    return args.trim().split(/\s+/);
  }

  return [];
}

/**
 * Extracts a port specified via CLI flags (--port, -p, --server-port).
 */
function extractPortFromArgs(args) {
  const tokens = normalizeArgsList(args);

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const eqFlags = ["--port=", "-p=", "--server-port="];
    let matchedEq = false;

    for (let j = 0; j < eqFlags.length; j += 1) {
      if (token.startsWith(eqFlags[j])) {
        matchedEq = true;
        const rawVal = token.slice(eqFlags[j].length);
        const parsed = parsePort(rawVal);
        if (parsed.valid) {
          return parsed.port;
        }
      }
    }

    if (matchedEq) {
      continue;
    }

    if (token === "--port" || token === "-p" || token === "--server-port") {
      if (i + 1 < tokens.length) {
        const parsed = parsePort(tokens[i + 1]);
        if (parsed.valid) {
          return parsed.port;
        }
      }
    }
  }

  return null;
}

/**
 * Replaces a CLI port flag value in PM2 args while preserving all other arguments.
 */
function replacePortInArgs(args, newPort) {
  const tokens = normalizeArgsList(args);
  const nextTokens = tokens.slice();
  const nextPortStr = String(newPort);

  for (let i = 0; i < nextTokens.length; i += 1) {
    const token = nextTokens[i];
    const eqFlags = ["--port=", "-p=", "--server-port="];

    for (let j = 0; j < eqFlags.length; j += 1) {
      if (token.startsWith(eqFlags[j])) {
        const prevParsed = parsePort(token.slice(eqFlags[j].length));
        nextTokens[i] = eqFlags[j] + nextPortStr;
        return {
          updated: true,
          args: nextTokens,
          previousPort: prevParsed.valid ? prevParsed.port : null,
        };
      }
    }

    if (token === "--port" || token === "-p" || token === "--server-port") {
      if (i + 1 < nextTokens.length) {
        const prevParsed = parsePort(nextTokens[i + 1]);
        nextTokens[i + 1] = nextPortStr;
        return {
          updated: true,
          args: nextTokens,
          previousPort: prevParsed.valid ? prevParsed.port : null,
        };
      }
    }
  }

  return {
    updated: false,
    args: nextTokens,
    previousPort: null,
  };
}

/**
 * Strips matching single or double quotes around an env value.
 */
function unquoteEnvValue(rawValue) {
  if (typeof rawValue !== "string") {
    return "";
  }

  const trimmed = rawValue.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === "\"" && last === "\"") || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }

  return trimmed;
}

/**
 * Parses a single .env line into { key, value } if it is a valid assignment, or null otherwise.
 */
function parseEnvAssignmentLine(line) {
  if (typeof line !== "string") {
    return null;
  }

  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return null;
  }

  let body = trimmed;
  if (body.startsWith("export ")) {
    body = body.slice("export ".length).trim();
  }

  const eqIndex = body.indexOf("=");
  if (eqIndex <= 0) {
    return null;
  }

  const key = body.slice(0, eqIndex).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return null;
  }

  const rawValue = body.slice(eqIndex + 1);
  return {
    key: key,
    value: unquoteEnvValue(rawValue),
  };
}

/**
 * Inspects a directory's .env file for a given key (default SERVER_PORT) and other port variables.
 */
function inspectEnvFile(dirPath, key) {
  const targetKey = key || "SERVER_PORT";
  const envPath = path.join(dirPath, ".env");

  if (!fs.existsSync(envPath)) {
    return {
      exists: false,
      path: envPath,
      key: targetKey,
      has_key: false,
      value: null,
      port_valid: false,
      other_port_keys: {},
    };
  }

  const content = fs.readFileSync(envPath, "utf8");
  const lines = content.split(/\r?\n/);

  let foundValue = null;
  let hasKey = false;
  const otherPortKeys = {};

  for (let i = 0; i < lines.length; i += 1) {
    const parsed = parseEnvAssignmentLine(lines[i]);
    if (!parsed) {
      continue;
    }

    if (parsed.key === targetKey) {
      hasKey = true;
      foundValue = parsed.value;
    } else if (/port/i.test(parsed.key)) {
      otherPortKeys[parsed.key] = parsed.value;
    }
  }

  const portCheck = parsePort(foundValue);

  return {
    exists: true,
    path: envPath,
    key: targetKey,
    has_key: hasKey,
    value: foundValue,
    port_valid: hasKey && portCheck.valid,
    other_port_keys: otherPortKeys,
  };
}

/**
 * Updates or inserts a port key in a directory's .env file while preserving comments, EOL style, and other keys.
 */
function upsertEnvPort(dirPath, newPort, options) {
  const opts = options || {};
  const targetKey = opts.key || "SERVER_PORT";
  const createIfMissing = opts.createIfMissing !== undefined ? Boolean(opts.createIfMissing) : true;
  const envPath = path.join(dirPath, ".env");
  const portStr = String(newPort);

  if (!fs.existsSync(envPath)) {
    if (!createIfMissing) {
      return {
        updated: false,
        created: false,
        added_key: false,
        previous_port: null,
        port: portStr,
        key: targetKey,
        path: envPath,
      };
    }

    fs.mkdirSync(dirPath, { recursive: true });
    fs.writeFileSync(envPath, targetKey + "=" + portStr + "\n", "utf8");
    return {
      updated: true,
      created: true,
      added_key: true,
      previous_port: null,
      port: portStr,
      key: targetKey,
      path: envPath,
    };
  }

  const rawContent = fs.readFileSync(envPath, "utf8");
  const eol = rawContent.includes("\r\n") ? "\r\n" : "\n";
  const hadTrailingNewline = rawContent.endsWith("\n");
  const lines = rawContent.split(/\r?\n/);

  if (hadTrailingNewline && lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  let matchedIndex = -1;
  let previousPort = null;

  for (let i = 0; i < lines.length; i += 1) {
    const parsed = parseEnvAssignmentLine(lines[i]);
    if (parsed && parsed.key === targetKey) {
      matchedIndex = i;
      previousPort = parsed.value;
    }
  }

  let addedKey = false;
  if (matchedIndex !== -1) {
    const currentLine = lines[matchedIndex];
    const exportPrefix = /^\s*export\s+/.test(currentLine) ? "export " : "";
    lines[matchedIndex] = exportPrefix + targetKey + "=" + portStr;
  } else {
    lines.push(targetKey + "=" + portStr);
    addedKey = true;
  }

  const nextContent = lines.join(eol) + (hadTrailingNewline || addedKey ? eol : "");
  fs.writeFileSync(envPath, nextContent, "utf8");

  return {
    updated: true,
    created: false,
    added_key: addedKey,
    previous_port: previousPort,
    port: portStr,
    key: targetKey,
    path: envPath,
  };
}

/**
 * Safely clones a plain config object without losing primitive values.
 */
function cloneConfig(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Reads and validates a full ecosystem.config.js object ({ apps: [...] }).
 */
function readFullEcosystem(ecosystemPath) {
  if (!fs.existsSync(ecosystemPath)) {
    const err = new Error("Ecosystem file not found at this location.");
    err.code = "ENOENT";
    throw err;
  }

  const resolved = path.resolve(ecosystemPath);
  delete require.cache[resolved];
  const loaded = require(resolved);

  if (!loaded || typeof loaded !== "object" || !Array.isArray(loaded.apps) || loaded.apps.length === 0) {
    const err = new Error("Invalid ecosystem.config.js: expected { apps: [...] } with at least one app.");
    err.code = "INVALID_ECOSYSTEM";
    throw err;
  }

  return cloneConfig(loaded);
}

/**
 * Locates the matching app entry inside an ecosystem.config.js apps array.
 */
function findAppInEcosystem(fullConfig, matchName, matchScript, ecosystemDir) {
  if (!fullConfig || !Array.isArray(fullConfig.apps) || fullConfig.apps.length === 0) {
    return null;
  }

  if (matchName) {
    for (let i = 0; i < fullConfig.apps.length; i += 1) {
      const app = fullConfig.apps[i];
      if (app && app.name === matchName) {
        return { index: i, app: app };
      }
    }
  }

  if (matchScript) {
    const targetScriptResolved = path.resolve(matchScript);
    for (let i = 0; i < fullConfig.apps.length; i += 1) {
      const app = fullConfig.apps[i];
      if (!app || !app.script) {
        continue;
      }

      const appBase = app.cwd
        ? (path.isAbsolute(app.cwd) ? app.cwd : path.resolve(ecosystemDir || ".", app.cwd))
        : (ecosystemDir || ".");
      const appScriptResolved = path.isAbsolute(app.script)
        ? path.resolve(app.script)
        : path.resolve(appBase, app.script);

      if (appScriptResolved === targetScriptResolved) {
        return { index: i, app: app };
      }
    }
  }

  if (!matchName && !matchScript && fullConfig.apps.length === 1) {
    return { index: 0, app: fullConfig.apps[0] };
  }

  return null;
}

/**
 * Formats a full ecosystem config object as CommonJS module.exports.
 */
function formatEcosystemContent(fullConfig) {
  return "module.exports = " + JSON.stringify(fullConfig, null, 2) + ";\n";
}

/**
 * Writes a fresh ecosystem.config.js file with { apps: [...] } and rethrows on error.
 */
async function writeNewEcosystem(options) {
  const fullConfig = {
    apps: [
      {
        name: options.name,
        script: options.script,
        cwd: options.cwd,
        env: {
          NODE_ENV: "production",
          SERVER_PORT: String(options.port),
        },
      },
    ],
  };

  await fsPromises.writeFile(options.ecosystemPath, formatEcosystemContent(fullConfig), "utf8");
  return fullConfig;
}

/**
 * Chooses which env key holds the port in an app's env object.
 */
function detectEcosystemPortKey(appEnv, preferredKey) {
  if (preferredKey) {
    return preferredKey;
  }

  if (appEnv && typeof appEnv === "object") {
    for (let i = 0; i < PORT_ENV_KEYS.length; i += 1) {
      const candidate = PORT_ENV_KEYS[i];
      if (appEnv[candidate] !== undefined && appEnv[candidate] !== null && String(appEnv[candidate]).trim() !== "") {
        return candidate;
      }
    }
  }

  return "SERVER_PORT";
}

/**
 * Non-destructively updates the target app's port in ecosystem.config.js while preserving { apps: [...] } and all other fields.
 */
async function updateEcosystemPort(ecosystemPath, newPort, options) {
  const opts = options || {};
  const rawBefore = await fsPromises.readFile(ecosystemPath, "utf8");
  const fullConfig = readFullEcosystem(ecosystemPath);
  const ecosystemDir = path.dirname(ecosystemPath);

  let match = findAppInEcosystem(fullConfig, opts.appName, opts.matchScript, ecosystemDir);
  if (!match && fullConfig.apps.length === 1 && !opts.strictMatch) {
    match = { index: 0, app: fullConfig.apps[0] };
  }

  if (!match) {
    throw new Error("Could not find matching app entry inside ecosystem.config.js");
  }

  const targetApp = match.app;
  if (!targetApp.env || typeof targetApp.env !== "object") {
    targetApp.env = {};
  }

  const portKey = detectEcosystemPortKey(targetApp.env, opts.portKey);
  const previousPort = targetApp.env[portKey] !== undefined ? String(targetApp.env[portKey]) : null;
  targetApp.env[portKey] = String(newPort);

  await fsPromises.writeFile(ecosystemPath, formatEcosystemContent(fullConfig), "utf8");

  return {
    fullConfig: fullConfig,
    appConfig: targetApp,
    portKey: portKey,
    previousPort: previousPort,
    rawBefore: rawBefore,
  };
}

/**
 * Resolves the effective cwd directory for an app config.
 */
function resolveAppCwd(appConfig, ecosystemPath, fallbackCwd) {
  const ecoDir = path.dirname(ecosystemPath);

  if (appConfig && typeof appConfig.cwd === "string" && appConfig.cwd.trim()) {
    const rawCwd = appConfig.cwd.trim();
    if (path.isAbsolute(rawCwd)) {
      return rawCwd;
    }
    return path.resolve(ecoDir, rawCwd);
  }

  if (fallbackCwd && typeof fallbackCwd === "string") {
    return fallbackCwd;
  }

  return ecoDir;
}

/**
 * Finds the ecosystem.config.js belonging to a specific PM2 process.
 */
function findProcessEcosystem(proc, baseDir, fallbackRoot) {
  const pm2Env = (proc && proc.pm2_env) || {};
  const candidates = [];

  if (pm2Env.pm_exec_path) {
    const execDirEco = path.join(path.dirname(pm2Env.pm_exec_path), "ecosystem.config.js");
    candidates.push({ filePath: execDirEco, strict: true });
  }

  if (pm2Env.pm_cwd) {
    const cwdEco = path.join(pm2Env.pm_cwd, "ecosystem.config.js");
    if (!candidates.some(function (item) { return item.filePath === cwdEco; })) {
      candidates.push({ filePath: cwdEco, strict: true });
    }
  }

  if (baseDir && fallbackRoot) {
    const safeRoot = resolveSafePath(baseDir, fallbackRoot);
    if (safeRoot.valid) {
      const rootEco = path.join(safeRoot.fullPath, "ecosystem.config.js");
      if (!candidates.some(function (item) { return item.filePath === rootEco; })) {
        candidates.push({ filePath: rootEco, strict: false });
      }
    }
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    if (!fs.existsSync(candidate.filePath)) {
      continue;
    }

    try {
      const fullConfig = readFullEcosystem(candidate.filePath);
      const ecoDir = path.dirname(candidate.filePath);
      let match = findAppInEcosystem(fullConfig, proc.name, pm2Env.pm_exec_path, ecoDir);

      if (!match && !candidate.strict && fullConfig.apps.length === 1) {
        match = { index: 0, app: fullConfig.apps[0] };
      }

      if (match) {
        return {
          ecosystemPath: candidate.filePath,
          fullConfig: fullConfig,
          appConfig: match.app,
          envDir: resolveAppCwd(match.app, candidate.filePath, pm2Env.pm_cwd),
        };
      }
    } catch (_err) {
      // Ignore unreadable or malformed candidates and continue searching.
    }
  }

  return null;
}

/**
 * Resolves the working directory for a PM2 process from pm_cwd or its matched ecosystem config.
 */
function resolveProcessDir(proc, ecoMatch) {
  const pm2Env = (proc && proc.pm2_env) || {};
  if (typeof pm2Env.pm_cwd === "string" && pm2Env.pm_cwd.trim()) {
    return pm2Env.pm_cwd.trim();
  }
  if (ecoMatch && typeof ecoMatch.envDir === "string" && ecoMatch.envDir.trim()) {
    return ecoMatch.envDir.trim();
  }
  return null;
}

/**
 * Checks whether a directory directly contains a .git folder or worktree file.
 */
function hasGitRepo(dirPath) {
  if (typeof dirPath !== "string" || !dirPath.trim()) {
    return false;
  }
  try {
    return fs.existsSync(path.join(dirPath.trim(), ".git"));
  } catch (_err) {
    return false;
  }
}

/**
 * Checks whether an entry script references SERVER_PORT or other port env keys.
 */
function inspectServerScriptForPort(scriptFullPath, expectedKey) {
  const targetKey = expectedKey || "SERVER_PORT";
  if (!scriptFullPath || !fs.existsSync(scriptFullPath)) {
    return {
      exists: false,
      readable: false,
      references_server_port: false,
      detected_keys: [],
    };
  }

  try {
    const stat = fs.statSync(scriptFullPath);
    if (!stat.isFile() || stat.size > 512 * 1024) {
      return {
        exists: true,
        readable: false,
        references_server_port: false,
        detected_keys: [],
      };
    }

    const content = fs.readFileSync(scriptFullPath, "utf8");
    const detectedKeys = [];

    for (let i = 0; i < PORT_ENV_KEYS.length; i += 1) {
      const key = PORT_ENV_KEYS[i];
      if (content.includes(key)) {
        detectedKeys.push(key);
      }
    }

    return {
      exists: true,
      readable: true,
      references_server_port: content.includes(targetKey),
      detected_keys: detectedKeys,
    };
  } catch (_err) {
    return {
      exists: true,
      readable: false,
      references_server_port: false,
      detected_keys: [],
    };
  }
}

/**
 * Reads the first valid numeric port from an env object using collision-aware ordering.
 */
function pickEnvPort(envObj, options) {
  if (!envObj || typeof envObj !== "object") {
    return null;
  }

  const opts = options || {};
  const dashboardPortNum = opts.dashboardPort ? Number(opts.dashboardPort) : null;
  const isDashboardProcess = Boolean(opts.isDashboardProcess);

  const serverPortParsed = parsePort(envObj.SERVER_PORT);
  const publicPortParsed = parsePort(envObj.PUBLIC_PORT);
  const genericPortParsed = parsePort(envObj.PORT);
  const appPortParsed = parsePort(envObj.APP_PORT);
  const httpPortParsed = parsePort(envObj.HTTP_PORT);

  const serverPortCollidesWithDashboard =
    !isDashboardProcess &&
    dashboardPortNum !== null &&
    serverPortParsed.valid &&
    serverPortParsed.port === dashboardPortNum;

  if (serverPortCollidesWithDashboard) {
    if (publicPortParsed.valid) {
      return { port: publicPortParsed.port, key: "PUBLIC_PORT" };
    }
    if (genericPortParsed.valid) {
      return { port: genericPortParsed.port, key: "PORT" };
    }
    if (appPortParsed.valid) {
      return { port: appPortParsed.port, key: "APP_PORT" };
    }
    if (httpPortParsed.valid) {
      return { port: httpPortParsed.port, key: "HTTP_PORT" };
    }
  }

  const ordered = [
    { key: "SERVER_PORT", parsed: serverPortParsed },
    { key: "PUBLIC_PORT", parsed: publicPortParsed },
    { key: "PORT", parsed: genericPortParsed },
    { key: "APP_PORT", parsed: appPortParsed },
    { key: "HTTP_PORT", parsed: httpPortParsed },
  ];

  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i].parsed.valid) {
      return { port: ordered[i].parsed.port, key: ordered[i].key };
    }
  }

  return null;
}

/**
 * Resolves the active or configured port for a PM2 process using live OS sockets, CLI args, ecosystem config, and collision-aware env vars.
 */
function resolveProcessPort(proc, livePortInfo, options) {
  const opts = options || {};
  const pm2Env = (proc && proc.pm2_env) || {};
  const status = pm2Env.status || "unknown";
  const pid = Number(proc && proc.pid);
  const liveInfo = livePortInfo || { pidToPorts: new Map(), parentToChildren: new Map() };
  const dashboardPortNum = opts.dashboardPort ? Number(opts.dashboardPort) : null;
  const isDashboardProcess =
    (opts.dashboardPid !== undefined && pid > 0 && pid === Number(opts.dashboardPid)) ||
    proc.name === "Ubuntu-Matrix";

  if (status === "online" && Number.isInteger(pid) && pid > 0) {
    const pidFamily = collectDescendantPids(pid, liveInfo.parentToChildren);
    const livePortsSet = new Set();

    for (let i = 0; i < pidFamily.length; i += 1) {
      const portsForPid = liveInfo.pidToPorts.get(pidFamily[i]);
      if (!portsForPid || portsForPid.length === 0) {
        continue;
      }

      for (let j = 0; j < portsForPid.length; j += 1) {
        livePortsSet.add(portsForPid[j]);
      }
    }

    if (livePortsSet.size > 0) {
      const sortedPorts = Array.from(livePortsSet).sort(function (a, b) {
        return a - b;
      });
      return {
        port: sortedPorts.length === 1 ? String(sortedPorts[0]) : sortedPorts.join(", "),
        ports: sortedPorts,
        port_source: "live",
        port_env_key: null,
      };
    }
  }

  const argPort = extractPortFromArgs(pm2Env.args);
  if (argPort !== null) {
    return {
      port: String(argPort),
      ports: [argPort],
      port_source: "args",
      port_env_key: null,
    };
  }

  const ecoMatch = opts.ecosystemMatch !== undefined
    ? opts.ecosystemMatch
    : findProcessEcosystem(proc, opts.baseDir);

  if (ecoMatch && ecoMatch.appConfig && ecoMatch.appConfig.env) {
    const ecoPort = pickEnvPort(ecoMatch.appConfig.env, {
      dashboardPort: dashboardPortNum,
      isDashboardProcess: isDashboardProcess,
    });
    if (ecoPort) {
      return {
        port: String(ecoPort.port),
        ports: [ecoPort.port],
        port_source: "ecosystem",
        port_env_key: ecoPort.key,
      };
    }
  }

  const innerEnvPort = pickEnvPort(pm2Env.env, {
    dashboardPort: dashboardPortNum,
    isDashboardProcess: isDashboardProcess,
  });
  if (innerEnvPort) {
    return {
      port: String(innerEnvPort.port),
      ports: [innerEnvPort.port],
      port_source: "env",
      port_env_key: innerEnvPort.key,
    };
  }

  const topEnvPort = pickEnvPort(pm2Env, {
    dashboardPort: dashboardPortNum,
    isDashboardProcess: isDashboardProcess,
  });
  if (topEnvPort) {
    return {
      port: String(topEnvPort.port),
      ports: [topEnvPort.port],
      port_source: "env",
      port_env_key: topEnvPort.key,
    };
  }

  return {
    port: "N/A",
    ports: [],
    port_source: "none",
    port_env_key: null,
  };
}

/**
 * Runs an external command asynchronously and resolves with stdout or empty string on error.
 */
function runCommandSafe(execFileFn, command, args, timeoutMs) {
  return new Promise(function (resolve) {
    try {
      execFileFn(command, args, { timeout: timeoutMs || 2000 }, function (err, stdout) {
        if (err || typeof stdout !== "string") {
          resolve("");
          return;
        }
        resolve(stdout);
      });
    } catch (_err) {
      resolve("");
    }
  });
}

/**
 * Creates a PM2 manager bound to dependencies for production or isolated tests.
 */
function createPm2Manager(deps) {
  const cfg = deps || {};
  const pm2 = cfg.pm2;
  const baseDir = cfg.baseDir || os.homedir();
  const execFileFn = cfg.execFile || defaultExecFile;
  const platform = cfg.platform || process.platform;
  const dashboardPort = cfg.dashboardPort !== undefined ? cfg.dashboardPort : process.env.SERVER_PORT;
  const dashboardPid = cfg.dashboardPid !== undefined ? cfg.dashboardPid : process.pid;
  const verifyTimeoutMs = cfg.verifyTimeoutMs !== undefined ? cfg.verifyTimeoutMs : 4000;
  const verifyIntervalMs = cfg.verifyIntervalMs !== undefined ? cfg.verifyIntervalMs : 250;

  async function collectLivePortMap() {
    if (platform === "win32") {
      const netstatOut = await runCommandSafe(execFileFn, "netstat", ["-ano", "-p", "TCP"], 4000);
      const parsed = parseNetstatOutput(netstatOut);
      return {
        pidToPorts: parsed.pidToPorts,
        allListeningPorts: parsed.allListeningPorts,
        parentToChildren: new Map(),
      };
    }

    const results = await Promise.all([
      runCommandSafe(execFileFn, "ss", ["-tlpn"], 2000),
      runCommandSafe(execFileFn, "ps", ["-eo", "pid=,ppid="], 2000),
    ]);

    const parsedSs = parseSsOutput(results[0]);
    const parentToChildren = parsePsTreeOutput(results[1]);

    return {
      pidToPorts: parsedSs.pidToPorts,
      allListeningPorts: parsedSs.allListeningPorts,
      parentToChildren: parentToChildren,
    };
  }

  function pm2List() {
    return new Promise(function (resolve, reject) {
      pm2.list(function (err, processes) {
        if (err) {
          reject(err);
          return;
        }
        resolve(Array.isArray(processes) ? processes : []);
      });
    });
  }

  function pm2Describe(idOrName) {
    return new Promise(function (resolve, reject) {
      pm2.describe(idOrName, function (err, list) {
        if (err) {
          reject(err);
          return;
        }
        resolve(Array.isArray(list) ? list : []);
      });
    });
  }

  function pm2StartApp(appConfig) {
    return new Promise(function (resolve, reject) {
      pm2.start(appConfig, { updateEnv: true }, function (err, apps) {
        if (err) {
          reject(err);
          return;
        }
        resolve(apps);
      });
    });
  }

  function pm2RestartProcess(pmId, opts) {
    return new Promise(function (resolve, reject) {
      const cb = function (err, apps) {
        if (err) {
          reject(err);
          return;
        }
        resolve(apps);
      };

      if (opts && Object.keys(opts).length > 0) {
        pm2.restart(pmId, opts, cb);
      } else {
        pm2.restart(pmId, cb);
      }
    });
  }

  /**
   * Restarts a PM2 process from its ecosystem.config.js when present, or preserves its stored env otherwise.
   */
  async function restartProcess(rawId) {
    if (rawId === undefined || rawId === null || !/^\d+$/.test(String(rawId).trim())) {
      return { statusCode: 400, ok: false, error: "Invalid process ID" };
    }

    const pmId = Number(rawId);
    const descList = await pm2Describe(pmId);
    const proc = descList[0];
    if (!proc) {
      return { statusCode: 404, ok: false, error: "Process not found" };
    }

    const isSelfRestart = Number(proc.pid) > 0 && Number(proc.pid) === Number(dashboardPid);
    const ecoMatch = findProcessEcosystem(proc, baseDir);

    const runRestart = function () {
      if (ecoMatch) {
        const appConfig = cloneConfig(ecoMatch.appConfig);
        appConfig.name = proc.name;
        appConfig.cwd = ecoMatch.envDir;
        return pm2StartApp(appConfig);
      }
      return pm2RestartProcess(pmId);
    };

    const mode = ecoMatch ? "ecosystem" : "pm2";

    if (isSelfRestart) {
      setTimeout(function () {
        runRestart().catch(function (restartErr) {
          console.error("Failed to restart dashboard:", restartErr);
        });
      }, 250);

      return {
        statusCode: 200,
        ok: true,
        message: "Restarting Ubuntu-Matrix now.",
        pm_id: pmId,
        mode: mode,
        self_restart: true,
      };
    }

    await runRestart();

    return {
      statusCode: 200,
      ok: true,
      message: ecoMatch ? "Process restarted from ecosystem.config.js" : "Process restarted",
      pm_id: pmId,
      mode: mode,
    };
  }

  function pm2StopProcess(pmId) {
    return new Promise(function (resolve, reject) {
      pm2.stop(pmId, function (err, apps) {
        if (err) {
          reject(err);
          return;
        }
        resolve(apps);
      });
    });
  }

  function pm2DeleteProcess(pmId) {
    return new Promise(function (resolve, reject) {
      pm2.delete(pmId, function (err, apps) {
        if (err) {
          reject(err);
          return;
        }
        resolve(apps);
      });
    });
  }

  function determinePortConfigMode(proc, ecoMatch) {
    if (ecoMatch) {
      return "ecosystem";
    }

    const pm2Env = (proc && proc.pm2_env) || {};
    if (extractPortFromArgs(pm2Env.args) !== null) {
      return "args";
    }

    if (pm2Env.pm_cwd && inspectEnvFile(pm2Env.pm_cwd, "SERVER_PORT").has_key) {
      return "env";
    }

    return "none";
  }

  async function getPm2Data() {
    const processes = await pm2List();
    const livePortInfo = await collectLivePortMap();

    return processes.map(function (proc) {
      const pm2Env = proc.pm2_env || {};
      const ecoMatch = findProcessEcosystem(proc, baseDir);
      const processDir = resolveProcessDir(proc, ecoMatch);
      const resolved = resolveProcessPort(proc, livePortInfo, {
        baseDir: baseDir,
        dashboardPort: dashboardPort,
        dashboardPid: dashboardPid,
        ecosystemMatch: ecoMatch,
      });
      const configMode = determinePortConfigMode(proc, ecoMatch);

      return {
        name: proc.name,
        port: resolved.port,
        ports: resolved.ports,
        port_source: resolved.port_source,
        port_env_key: resolved.port_env_key,
        cwd: pm2Env.pm_cwd || null,
        has_git: hasGitRepo(processDir),
        can_change_port: configMode !== "none",
        port_config_mode: configMode,
        status: pm2Env.status,
        cpu: proc.monit ? proc.monit.cpu : 0,
        memory: proc.monit ? proc.monit.memory : 0,
        uptime: pm2Env.pm_uptime,
        pm_id: proc.pm_id,
      };
    });
  }

  async function getUsedPorts(excludePmId, excludePid) {
    const processes = await pm2List();
    const livePortInfo = await collectLivePortMap();
    const used = new Set();

    const excludedLivePorts = new Set();
    if (excludePid !== undefined && excludePid !== null && Number(excludePid) > 0) {
      const family = collectDescendantPids(Number(excludePid), livePortInfo.parentToChildren);
      for (let i = 0; i < family.length; i += 1) {
        const ports = livePortInfo.pidToPorts.get(family[i]) || [];
        for (let j = 0; j < ports.length; j += 1) {
          excludedLivePorts.add(ports[j]);
        }
      }
    }

    for (const port of livePortInfo.allListeningPorts) {
      if (!excludedLivePorts.has(port)) {
        used.add(port);
      }
    }

    for (let i = 0; i < processes.length; i += 1) {
      const proc = processes[i];
      if (excludePmId !== undefined && excludePmId !== null && Number(proc.pm_id) === Number(excludePmId)) {
        continue;
      }

      const resolved = resolveProcessPort(proc, livePortInfo, {
        baseDir: baseDir,
        dashboardPort: dashboardPort,
        dashboardPid: dashboardPid,
      });

      for (let j = 0; j < resolved.ports.length; j += 1) {
        used.add(resolved.ports[j]);
      }
    }

    return used;
  }

  async function verifyProcessPort(targetIdOrName, expectedPort, options) {
    const opts = options || {};
    const expectedNum = Number(expectedPort);
    const portKeyLabel = opts.portKey || "SERVER_PORT";
    const deadline = Date.now() + verifyTimeoutMs;

    while (true) {
      const descList = await pm2Describe(targetIdOrName);
      const proc = descList[0];

      if (proc && proc.pm2_env) {
        const status = proc.pm2_env.status;
        if (status === "errored" || status === "stopped") {
          return {
            verified: false,
            failed: true,
            status: status,
            actual_port: null,
            live_ports: [],
            error: "Process entered '" + status + "' state after starting on port " + expectedNum + ".",
          };
        }

        if (status === "online" && Number(proc.pid) > 0) {
          const livePortInfo = await collectLivePortMap();
          const family = collectDescendantPids(Number(proc.pid), livePortInfo.parentToChildren);
          const livePortsSet = new Set();

          for (let i = 0; i < family.length; i += 1) {
            const pidPorts = livePortInfo.pidToPorts.get(family[i]) || [];
            for (let j = 0; j < pidPorts.length; j += 1) {
              livePortsSet.add(pidPorts[j]);
            }
          }

          const livePorts = Array.from(livePortsSet).sort(function (a, b) {
            return a - b;
          });

          if (livePorts.includes(expectedNum)) {
            return {
              verified: true,
              failed: false,
              status: "online",
              actual_port: expectedNum,
              live_ports: livePorts,
              warning: null,
            };
          }

          if (Date.now() >= deadline) {
            if (livePorts.length > 0) {
              return {
                verified: false,
                failed: false,
                status: "online",
                actual_port: livePorts[0],
                live_ports: livePorts,
                warning:
                  "Process is online on port " +
                  livePorts.join(", ") +
                  " instead of " +
                  expectedNum +
                  ". Verify the app reads " +
                  portKeyLabel +
                  ".",
              };
            }

            return {
              verified: false,
              failed: false,
              status: "online",
              actual_port: null,
              live_ports: [],
              warning:
                "Process is online, but a listening socket on port " +
                expectedNum +
                " was not detected yet.",
            };
          }
        }
      }

      if (Date.now() >= deadline) {
        const fallbackStatus = proc && proc.pm2_env ? proc.pm2_env.status : "unknown";
        return {
          verified: false,
          failed: false,
          status: fallbackStatus,
          actual_port: null,
          live_ports: [],
          warning:
            "Process did not finish binding port " +
            expectedNum +
            " within " +
            verifyTimeoutMs +
            "ms (status: " +
            fallbackStatus +
            ").",
        };
      }

      await new Promise(function (resolve) {
        setTimeout(resolve, verifyIntervalMs);
      });
    }
  }

  async function validateNewServer(params) {
    const rootInput = params.root;
    const serverPathInput = params.serverPath;
    const portInput = params.port;

    const checks = [];
    const safeRoot = resolveSafePath(baseDir, rootInput);

    if (!safeRoot.valid) {
      checks.push({ id: "root", level: "error", label: "Root folder", message: safeRoot.error });
      return {
        statusCode: 400,
        message: "root folder invalid",
        can_create: false,
        checks: checks,
        env_check: null,
        script_check: null,
        port_check: null,
      };
    }

    const rootPath = safeRoot.fullPath;
    const ecosystemPath = path.join(rootPath, "ecosystem.config.js");

    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
      checks.push({ id: "root", level: "error", label: "Root folder", message: "Root folder not found" });
      return {
        statusCode: 404,
        message: "root folder not found",
        can_create: false,
        checks: checks,
        env_check: null,
        script_check: null,
        port_check: null,
      };
    }

    checks.push({ id: "root", level: "pass", label: "Root folder", message: "Found folder: " + safeRoot.normalizedRelative });

    if (fs.existsSync(ecosystemPath)) {
      checks.push({
        id: "ecosystem",
        level: "error",
        label: "Ecosystem config",
        message: "ecosystem.config.js already exists in this folder",
      });
      return {
        statusCode: 200,
        message: "ecosystem exists",
        can_create: false,
        checks: checks,
        env_check: inspectEnvFile(rootPath, "SERVER_PORT"),
        script_check: null,
        port_check: null,
      };
    }

    checks.push({
      id: "ecosystem",
      level: "pass",
      label: "Ecosystem config",
      message: "Will generate ecosystem.config.js with SERVER_PORT",
    });

    const safeScript = resolveSafePath(rootPath, serverPathInput);
    if (!safeScript.valid || !fs.existsSync(safeScript.fullPath) || !fs.statSync(safeScript.fullPath).isFile()) {
      checks.push({ id: "script", level: "error", label: "Server entry file", message: "Server file not found" });
      return {
        statusCode: 404,
        message: "server file not found",
        can_create: false,
        checks: checks,
        env_check: inspectEnvFile(rootPath, "SERVER_PORT"),
        script_check: null,
        port_check: null,
      };
    }

    checks.push({
      id: "script",
      level: "pass",
      label: "Server entry file",
      message: "Found file: " + safeScript.normalizedRelative,
    });

    let portCheck = { valid: true, port: null, error: null, in_use: false };
    if (portInput !== undefined && portInput !== null && String(portInput).trim() !== "") {
      const parsedPort = parsePort(portInput);
      if (!parsedPort.valid) {
        portCheck = { valid: false, port: null, error: parsedPort.error, in_use: false };
        checks.push({ id: "port", level: "error", label: "Port", message: parsedPort.error });
      } else {
        const usedPorts = await getUsedPorts();
        if (usedPorts.has(parsedPort.port)) {
          portCheck = {
            valid: false,
            port: parsedPort.port,
            error: "Port " + parsedPort.port + " is already in use",
            in_use: true,
          };
          checks.push({ id: "port", level: "error", label: "Port", message: portCheck.error });
        } else {
          portCheck = { valid: true, port: parsedPort.port, error: null, in_use: false };
          checks.push({ id: "port", level: "pass", label: "Port", message: "Port " + parsedPort.port + " is available" });
        }
      }
    }

    const envCheck = inspectEnvFile(rootPath, "SERVER_PORT");
    if (!envCheck.exists) {
      checks.push({
        id: "env",
        level: "warn",
        label: ".env SERVER_PORT",
        message: "No .env file found; Create Server will create .env with SERVER_PORT",
      });
    } else if (!envCheck.has_key) {
      checks.push({
        id: "env",
        level: "warn",
        label: ".env SERVER_PORT",
        message: ".env exists without SERVER_PORT; Create Server will add SERVER_PORT",
      });
    } else if (!envCheck.port_valid) {
      checks.push({
        id: "env",
        level: "warn",
        label: ".env SERVER_PORT",
        message: ".env SERVER_PORT is invalid (" + envCheck.value + "); Create Server will update it",
      });
    } else if (portCheck.valid && portCheck.port !== null && Number(envCheck.value) !== portCheck.port) {
      checks.push({
        id: "env",
        level: "warn",
        label: ".env SERVER_PORT",
        message: ".env currently has SERVER_PORT=" + envCheck.value + "; Create Server will update it to " + portCheck.port,
      });
    } else {
      checks.push({
        id: "env",
        level: "pass",
        label: ".env SERVER_PORT",
        message: ".env has SERVER_PORT=" + envCheck.value,
      });
    }

    const scriptCheck = inspectServerScriptForPort(safeScript.fullPath, "SERVER_PORT");
    if (scriptCheck.readable) {
      if (scriptCheck.references_server_port) {
        checks.push({
          id: "script_env",
          level: "pass",
          label: "Script port binding",
          message: "Server script references SERVER_PORT",
        });
      } else if (scriptCheck.detected_keys.length > 0) {
        checks.push({
          id: "script_env",
          level: "warn",
          label: "Script port binding",
          message:
            "Server script references " +
            scriptCheck.detected_keys.join(", ") +
            " instead of SERVER_PORT; verify it uses SERVER_PORT",
        });
      } else {
        checks.push({
          id: "script_env",
          level: "warn",
          label: "Script port binding",
          message: "Could not find SERVER_PORT in entry script (it may read it in an imported module)",
        });
      }
    }

    const processes = await pm2List();
    const appName = path.basename(rootPath);
    const duplicate = processes.find(function (proc) {
      return proc.name === appName;
    });
    if (duplicate) {
      checks.push({
        id: "pm2_name",
        level: "error",
        label: "PM2 name",
        message: "A PM2 process named '" + appName + "' already exists",
      });
    } else {
      checks.push({
        id: "pm2_name",
        level: "pass",
        label: "PM2 name",
        message: "PM2 name '" + appName + "' is available",
      });
    }

    const hasError = checks.some(function (item) {
      return item.level === "error";
    });

    return {
      statusCode: 200,
      message: hasError ? "validation failed" : "valid",
      can_create: !hasError,
      checks: checks,
      env_check: envCheck,
      script_check: scriptCheck,
      port_check: portCheck,
    };
  }

  function resolveEcosystemFileLocation(fileLocationInput) {
    const safeLoc = resolveSafePath(baseDir, fileLocationInput);
    if (!safeLoc.valid) {
      return { valid: false, ecosystemPath: null, error: safeLoc.error, statusCode: 400 };
    }

    let candidatePath = safeLoc.fullPath;
    if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
      return { valid: true, ecosystemPath: candidatePath, error: null, statusCode: 200 };
    }

    candidatePath = path.join(safeLoc.fullPath, "ecosystem.config.js");
    if (!fs.existsSync(candidatePath)) {
      return {
        valid: false,
        ecosystemPath: candidatePath,
        error: "Ecosystem file not found at this location.",
        statusCode: 404,
      };
    }

    return { valid: true, ecosystemPath: candidatePath, error: null, statusCode: 200 };
  }

  async function inspectExistingEcosystem(params) {
    const fileLocation = params.fileLocation;
    const overrideInput = params.overridePort;

    if (!fileLocation || String(fileLocation).trim() === "") {
      return {
        statusCode: 400,
        error: "Missing file_location parameter",
        can_create: false,
        checks: [{ id: "ecosystem", level: "error", label: "Ecosystem config", message: "Enter an ecosystem folder" }],
      };
    }

    const loc = resolveEcosystemFileLocation(fileLocation);
    if (!loc.valid) {
      return {
        statusCode: loc.statusCode,
        error: loc.error,
        can_create: false,
        checks: [{ id: "ecosystem", level: "error", label: "Ecosystem config", message: loc.error }],
      };
    }

    let fullConfig;
    try {
      fullConfig = readFullEcosystem(loc.ecosystemPath);
    } catch (err) {
      const code = err.code === "ENOENT" ? 404 : 400;
      return {
        statusCode: code,
        error: err.message,
        can_create: false,
        checks: [{ id: "ecosystem", level: "error", label: "Ecosystem config", message: err.message }],
      };
    }

    const appConfig = fullConfig.apps[0];
    const appName = appConfig.name || path.basename(path.dirname(loc.ecosystemPath));
    const appEnv = appConfig.env && typeof appConfig.env === "object" ? appConfig.env : {};
    const ecoServerPortRaw = appEnv.SERVER_PORT;
    const ecoPortParsed = parsePort(ecoServerPortRaw);
    const envDir = resolveAppCwd(appConfig, loc.ecosystemPath);
    const envCheck = inspectEnvFile(envDir, "SERVER_PORT");
    const checks = [];

    const hasOverride =
      overrideInput !== undefined &&
      overrideInput !== null &&
      String(overrideInput).trim() !== "" &&
      String(overrideInput).trim() !== "-1";

    const usedPorts = await getUsedPorts();
    let overrideCheck = { provided: hasOverride, valid: true, port: null, error: null };

    if (hasOverride) {
      const parsedOverride = parsePort(overrideInput);
      if (!parsedOverride.valid) {
        overrideCheck = { provided: true, valid: false, port: null, error: parsedOverride.error };
        checks.push({ id: "override", level: "error", label: "Override port", message: parsedOverride.error });
      } else if (usedPorts.has(parsedOverride.port)) {
        overrideCheck = {
          provided: true,
          valid: false,
          port: parsedOverride.port,
          error: "Override port " + parsedOverride.port + " is already in use",
        };
        checks.push({ id: "override", level: "error", label: "Override port", message: overrideCheck.error });
      } else {
        overrideCheck = { provided: true, valid: true, port: parsedOverride.port, error: null };
        checks.push({
          id: "override",
          level: "pass",
          label: "Override port",
          message: "Override port " + parsedOverride.port + " is available and will sync ecosystem + .env",
        });
      }
    }

    const hasValidOverride = hasOverride && overrideCheck.valid;

    if (ecoServerPortRaw === undefined || ecoServerPortRaw === null || String(ecoServerPortRaw).trim() === "") {
      if (hasValidOverride) {
        checks.push({
          id: "ecosystem_port",
          level: "warn",
          label: "ecosystem.config.js SERVER_PORT",
          message: "Missing SERVER_PORT in ecosystem.config.js; override will add SERVER_PORT=" + overrideCheck.port,
        });
      } else {
        checks.push({
          id: "ecosystem_port",
          level: "error",
          label: "ecosystem.config.js SERVER_PORT",
          message: "ecosystem.config.js is missing env.SERVER_PORT (enter an override port or add SERVER_PORT)",
        });
      }
    } else if (!ecoPortParsed.valid) {
      if (hasValidOverride) {
        checks.push({
          id: "ecosystem_port",
          level: "warn",
          label: "ecosystem.config.js SERVER_PORT",
          message: "Invalid SERVER_PORT (" + ecoServerPortRaw + "); override will set SERVER_PORT=" + overrideCheck.port,
        });
      } else {
        checks.push({
          id: "ecosystem_port",
          level: "error",
          label: "ecosystem.config.js SERVER_PORT",
          message: "ecosystem.config.js SERVER_PORT is invalid (" + ecoServerPortRaw + ")",
        });
      }
    } else {
      checks.push({
        id: "ecosystem_port",
        level: "pass",
        label: "ecosystem.config.js SERVER_PORT",
        message: "ecosystem.config.js has SERVER_PORT=" + ecoPortParsed.port,
      });
    }

    if (!envCheck.exists) {
      if (hasValidOverride) {
        checks.push({
          id: "env_port",
          level: "warn",
          label: ".env SERVER_PORT",
          message: ".env file missing; override will create .env with SERVER_PORT=" + overrideCheck.port,
        });
      } else {
        checks.push({
          id: "env_port",
          level: "error",
          label: ".env SERVER_PORT",
          message: ".env file not found in " + envDir + " (enter an override port to create it)",
        });
      }
    } else if (!envCheck.has_key) {
      if (hasValidOverride) {
        checks.push({
          id: "env_port",
          level: "warn",
          label: ".env SERVER_PORT",
          message: ".env is missing SERVER_PORT; override will add SERVER_PORT=" + overrideCheck.port,
        });
      } else {
        checks.push({
          id: "env_port",
          level: "error",
          label: ".env SERVER_PORT",
          message: ".env file is missing SERVER_PORT (enter an override port or add SERVER_PORT to .env)",
        });
      }
    } else if (!envCheck.port_valid) {
      if (hasValidOverride) {
        checks.push({
          id: "env_port",
          level: "warn",
          label: ".env SERVER_PORT",
          message: ".env SERVER_PORT is invalid (" + envCheck.value + "); override will update it to " + overrideCheck.port,
        });
      } else {
        checks.push({
          id: "env_port",
          level: "error",
          label: ".env SERVER_PORT",
          message: ".env SERVER_PORT is invalid (" + envCheck.value + ")",
        });
      }
    } else if (!hasValidOverride && ecoPortParsed.valid && Number(envCheck.value) !== ecoPortParsed.port) {
      checks.push({
        id: "env_sync",
        level: "error",
        label: ".env & ecosystem sync",
        message:
          "Mismatch: ecosystem.config.js has SERVER_PORT=" +
          ecoPortParsed.port +
          " but .env has SERVER_PORT=" +
          envCheck.value +
          " (set an override port to sync both)",
      });
    } else {
      checks.push({
        id: "env_port",
        level: "pass",
        label: ".env SERVER_PORT",
        message: hasValidOverride
          ? ".env currently has SERVER_PORT=" + envCheck.value + "; override will set " + overrideCheck.port
          : ".env matches ecosystem.config.js (SERVER_PORT=" + envCheck.value + ")",
      });
    }

    const effectivePort = hasValidOverride
      ? overrideCheck.port
      : (ecoPortParsed.valid ? ecoPortParsed.port : null);

    if (!hasOverride && ecoPortParsed.valid && usedPorts.has(ecoPortParsed.port)) {
      checks.push({
        id: "port_free",
        level: "error",
        label: "Port availability",
        message: "Port " + ecoPortParsed.port + " is already in use",
      });
    } else if (!hasOverride && ecoPortParsed.valid) {
      checks.push({
        id: "port_free",
        level: "pass",
        label: "Port availability",
        message: "Port " + ecoPortParsed.port + " is available",
      });
    }

    let scriptCheck = null;
    if (appConfig.script) {
      const scriptFullPath = path.isAbsolute(appConfig.script)
        ? appConfig.script
        : path.resolve(envDir, appConfig.script);
      if (fs.existsSync(scriptFullPath)) {
        scriptCheck = inspectServerScriptForPort(scriptFullPath, "SERVER_PORT");
        if (scriptCheck.readable && !scriptCheck.references_server_port) {
          checks.push({
            id: "script_env",
            level: "warn",
            label: "Script port binding",
            message:
              scriptCheck.detected_keys.length > 0
                ? "Entry script references " + scriptCheck.detected_keys.join(", ") + " instead of SERVER_PORT"
                : "Could not find SERVER_PORT in entry script",
          });
        }
      }
    }

    const processes = await pm2List();
    const duplicate = processes.find(function (proc) {
      return proc.name === appName;
    });
    if (duplicate) {
      checks.push({
        id: "pm2_name",
        level: "error",
        label: "PM2 name",
        message: "PM2 process '" + appName + "' is already registered (ID " + duplicate.pm_id + ")",
      });
    } else {
      checks.push({
        id: "pm2_name",
        level: "pass",
        label: "PM2 name",
        message: "PM2 name '" + appName + "' is available",
      });
    }

    const hasError = checks.some(function (item) {
      return item.level === "error";
    });

    return {
      statusCode: 200,
      name: appName,
      port: ecoPortParsed.valid ? String(ecoPortParsed.port) : (ecoServerPortRaw !== undefined ? String(ecoServerPortRaw) : "N/A"),
      effective_port: effectivePort !== null ? String(effectivePort) : null,
      can_create: !hasError,
      checks: checks,
      env_check: envCheck,
      ecosystem_check: {
        path: loc.ecosystemPath,
        has_server_port: ecoServerPortRaw !== undefined && ecoServerPortRaw !== null && String(ecoServerPortRaw).trim() !== "",
        server_port: ecoServerPortRaw !== undefined ? String(ecoServerPortRaw) : null,
        valid_server_port: ecoPortParsed.valid,
      },
      override_check: overrideCheck,
      script_check: scriptCheck,
    };
  }

  async function createServerWithNewConfig(params) {
    const validation = await validateNewServer({
      root: params.root,
      serverPath: params.serverPath,
      port: params.port,
    });

    if (!validation.port_check || !validation.port_check.valid) {
      return {
        statusCode: 400,
        ok: false,
        error: (validation.port_check && validation.port_check.error) || "A valid free port is required",
        checks: validation.checks,
      };
    }

    if (!validation.can_create) {
      const firstError = validation.checks.find(function (item) {
        return item.level === "error";
      });
      return {
        statusCode: 400,
        ok: false,
        error: firstError ? firstError.message : "Validation failed",
        checks: validation.checks,
      };
    }

    const safeRoot = resolveSafePath(baseDir, params.root);
    const safeScript = resolveSafePath(safeRoot.fullPath, params.serverPath);
    const ecosystemPath = path.join(safeRoot.fullPath, "ecosystem.config.js");
    const appName = path.basename(safeRoot.fullPath);
    const targetPort = validation.port_check.port;

    let envSync;
    let fullConfig;
    try {
      envSync = upsertEnvPort(safeRoot.fullPath, targetPort, {
        key: "SERVER_PORT",
        createIfMissing: true,
      });

      fullConfig = await writeNewEcosystem({
        name: appName,
        script: safeScript.normalizedRelative,
        cwd: safeRoot.fullPath,
        port: targetPort,
        ecosystemPath: ecosystemPath,
      });
    } catch (err) {
      return {
        statusCode: 500,
        ok: false,
        error: "Failed to write server configuration: " + err.message,
      };
    }

    try {
      await pm2StartApp(fullConfig.apps[0]);
    } catch (err) {
      return {
        statusCode: 500,
        ok: false,
        error: "Failed to start PM2 server: " + err.message,
      };
    }

    const verification = await verifyProcessPort(appName, targetPort, { portKey: "SERVER_PORT" });
    if (verification.failed) {
      return {
        statusCode: 500,
        ok: false,
        verified: false,
        error: verification.error,
        status: verification.status,
        port: String(targetPort),
        actual_port: verification.actual_port,
        env_sync: envSync,
      };
    }

    return {
      statusCode: 200,
      ok: true,
      message: verification.verified
        ? "Server started and listening on port " + targetPort
        : "Server started, port verification warning",
      name: appName,
      port: String(targetPort),
      verified: verification.verified,
      actual_port: verification.actual_port,
      live_ports: verification.live_ports,
      status: verification.status,
      warning: verification.warning,
      env_sync: envSync,
    };
  }

  async function createServerWithExistingConfig(params) {
    const rootInput = params.root;
    const rawPort = params.port;

    const hasOverride =
      rawPort !== undefined &&
      rawPort !== null &&
      String(rawPort).trim() !== "" &&
      String(rawPort).trim() !== "-1";

    const inspection = await inspectExistingEcosystem({
      fileLocation: rootInput,
      overridePort: hasOverride ? rawPort : undefined,
    });

    if (inspection.statusCode !== 200) {
      return {
        statusCode: inspection.statusCode,
        ok: false,
        error: inspection.error,
        checks: inspection.checks,
      };
    }

    if (!inspection.can_create) {
      const firstError = inspection.checks.find(function (item) {
        return item.level === "error";
      });
      return {
        statusCode: 400,
        ok: false,
        error: firstError ? firstError.message : "Pre-flight checks failed",
        checks: inspection.checks,
      };
    }

    const ecosystemPath = inspection.ecosystem_check.path;
    const targetPort = Number(inspection.effective_port);
    let fullConfig = readFullEcosystem(ecosystemPath);
    let appConfig = fullConfig.apps[0];
    const envDir = resolveAppCwd(appConfig, ecosystemPath);

    let envSync = null;
    if (hasOverride) {
      try {
        const ecoUpdate = await updateEcosystemPort(ecosystemPath, targetPort, {
          appName: appConfig.name,
          portKey: "SERVER_PORT",
        });
        appConfig = ecoUpdate.appConfig;
        envSync = upsertEnvPort(envDir, targetPort, {
          key: "SERVER_PORT",
          createIfMissing: true,
        });
      } catch (err) {
        return {
          statusCode: 500,
          ok: false,
          error: "Failed to update ecosystem/.env port: " + err.message,
        };
      }
    }

    try {
      await pm2StartApp(appConfig);
    } catch (err) {
      return {
        statusCode: 500,
        ok: false,
        error: "Failed to start PM2 server: " + err.message,
      };
    }

    const verification = await verifyProcessPort(appConfig.name, targetPort, { portKey: "SERVER_PORT" });
    if (verification.failed) {
      return {
        statusCode: 500,
        ok: false,
        verified: false,
        error: verification.error,
        status: verification.status,
        port: String(targetPort),
        actual_port: verification.actual_port,
        env_sync: envSync,
      };
    }

    return {
      statusCode: 200,
      ok: true,
      message: verification.verified
        ? "Server started and listening on port " + targetPort
        : "Server started, port verification warning",
      name: appConfig.name,
      port: String(targetPort),
      verified: verification.verified,
      actual_port: verification.actual_port,
      live_ports: verification.live_ports,
      status: verification.status,
      warning: verification.warning,
      env_sync: envSync,
    };
  }

  async function changeActiveServerPort(params) {
    const parsedPort = parsePort(params.port);
    if (!parsedPort.valid) {
      return { statusCode: 400, ok: false, error: parsedPort.error };
    }

    const newPort = parsedPort.port;
    const rawId = params.pmId;
    if (rawId === undefined || rawId === null || String(rawId).trim() === "" || !/^\d+$/.test(String(rawId).trim())) {
      return { statusCode: 400, ok: false, error: "Valid PM2 process ID is required" };
    }

    const pmId = Number(rawId);
    const descList = await pm2Describe(pmId);
    const proc = descList[0];
    if (!proc) {
      return { statusCode: 404, ok: false, error: "Process not found" };
    }

    const livePortInfo = await collectLivePortMap();
    const ecoMatch = findProcessEcosystem(proc, baseDir, params.root);
    const currentResolved = resolveProcessPort(proc, livePortInfo, {
      baseDir: baseDir,
      dashboardPort: dashboardPort,
      dashboardPid: dashboardPid,
      ecosystemMatch: ecoMatch,
    });

    if (currentResolved.ports.includes(newPort)) {
      return { statusCode: 400, ok: false, error: "Server is already configured for port " + newPort };
    }

    const usedPorts = await getUsedPorts(pmId, proc.pid);
    if (usedPorts.has(newPort)) {
      return { statusCode: 400, ok: false, error: "Port " + newPort + " is already in use by another service" };
    }

    const pm2Env = proc.pm2_env || {};
    const isSelfRestart = Number(proc.pid) > 0 && Number(proc.pid) === Number(dashboardPid);

    if (ecoMatch) {
      const envDir = ecoMatch.envDir;
      const envPath = path.join(envDir, ".env");
      const hadEnvBefore = fs.existsSync(envPath);
      const rawEnvBefore = hadEnvBefore ? fs.readFileSync(envPath, "utf8") : null;

      let ecoResult;
      let envSync;
      try {
        ecoResult = await updateEcosystemPort(ecoMatch.ecosystemPath, newPort, {
          appName: proc.name,
          matchScript: pm2Env.pm_exec_path,
          strictMatch: true,
        });

        envSync = upsertEnvPort(envDir, newPort, {
          key: ecoResult.portKey,
          createIfMissing: ecoResult.portKey === "SERVER_PORT",
        });
      } catch (err) {
        return {
          statusCode: 500,
          ok: false,
          error: "Failed to update configuration files: " + err.message,
        };
      }

      if (isSelfRestart) {
        setTimeout(function () {
          pm2StartApp(ecoResult.appConfig).catch(function (restartErr) {
            console.error("Failed to restart dashboard on new port:", restartErr);
          });
        }, 250);

        return {
          statusCode: 200,
          ok: true,
          self_restart: true,
          verified: true,
          port: String(newPort),
          port_key: ecoResult.portKey,
          env_sync: envSync,
          message: "Dashboard port updated to " + newPort + "; restarting Ubuntu-Matrix now.",
        };
      }

      try {
        await pm2StartApp(ecoResult.appConfig);
      } catch (err) {
        try {
          await fsPromises.writeFile(ecoMatch.ecosystemPath, ecoResult.rawBefore, "utf8");
          if (hadEnvBefore) {
            fs.writeFileSync(envPath, rawEnvBefore, "utf8");
          } else if (fs.existsSync(envPath)) {
            fs.unlinkSync(envPath);
          }
        } catch (rollbackErr) {
          console.error("Rollback error after PM2 start failure:", rollbackErr);
        }

        return {
          statusCode: 500,
          ok: false,
          error: "Failed to restart process on port " + newPort + ": " + err.message,
        };
      }

      const verification = await verifyProcessPort(pmId, newPort, { portKey: ecoResult.portKey });
      if (verification.failed) {
        return {
          statusCode: 500,
          ok: false,
          verified: false,
          error: verification.error,
          status: verification.status,
          port: String(newPort),
          actual_port: verification.actual_port,
          port_key: ecoResult.portKey,
          env_sync: envSync,
        };
      }

      return {
        statusCode: 200,
        ok: true,
        verified: verification.verified,
        port: String(newPort),
        actual_port: verification.actual_port,
        live_ports: verification.live_ports,
        status: verification.status,
        warning: verification.warning,
        port_key: ecoResult.portKey,
        env_sync: envSync,
        message: verification.verified
          ? "Server restarted and verified on port " + newPort
          : "Server restarted, port verification warning",
      };
    }

    const argUpdate = replacePortInArgs(pm2Env.args, newPort);
    if (argUpdate.updated) {
      try {
        await pm2RestartProcess(pmId, {
          args: argUpdate.args,
        });
      } catch (err) {
        return {
          statusCode: 500,
          ok: false,
          error: "Failed to restart process with updated port arguments: " + err.message,
        };
      }

      const verification = await verifyProcessPort(pmId, newPort, { portKey: "CLI --port" });
      if (verification.failed) {
        return {
          statusCode: 500,
          ok: false,
          verified: false,
          error: verification.error,
          status: verification.status,
          port: String(newPort),
          actual_port: verification.actual_port,
        };
      }

      return {
        statusCode: 200,
        ok: true,
        verified: verification.verified,
        port: String(newPort),
        actual_port: verification.actual_port,
        live_ports: verification.live_ports,
        status: verification.status,
        warning: verification.warning,
        message: verification.verified
          ? "Server restarted and verified on port " + newPort
          : "Server restarted, port verification warning",
      };
    }

    if (pm2Env.pm_cwd) {
      const envCheck = inspectEnvFile(pm2Env.pm_cwd, "SERVER_PORT");
      if (envCheck.exists && envCheck.has_key) {
        const rawEnvBefore = fs.readFileSync(envCheck.path, "utf8");
        const envSync = upsertEnvPort(pm2Env.pm_cwd, newPort, {
          key: "SERVER_PORT",
          createIfMissing: false,
        });

        try {
          const envRestartConfig = {
            name: proc.name,
            script: pm2Env.pm_exec_path,
            cwd: pm2Env.pm_cwd,
            env: {
              SERVER_PORT: String(newPort),
            },
          };
          if (pm2Env.args !== undefined) {
            envRestartConfig.args = pm2Env.args;
          }
          if (pm2Env.exec_interpreter) {
            envRestartConfig.interpreter = pm2Env.exec_interpreter;
          }
          await pm2StartApp(envRestartConfig);
        } catch (err) {
          fs.writeFileSync(envCheck.path, rawEnvBefore, "utf8");
          return {
            statusCode: 500,
            ok: false,
            error: "Failed to restart process on port " + newPort + ": " + err.message,
          };
        }

        const verification = await verifyProcessPort(pmId, newPort, { portKey: "SERVER_PORT" });
        if (verification.failed) {
          return {
            statusCode: 500,
            ok: false,
            verified: false,
            error: verification.error,
            status: verification.status,
            port: String(newPort),
            actual_port: verification.actual_port,
            env_sync: envSync,
          };
        }

        return {
          statusCode: 200,
          ok: true,
          verified: verification.verified,
          port: String(newPort),
          actual_port: verification.actual_port,
          live_ports: verification.live_ports,
          status: verification.status,
          warning: verification.warning,
          env_sync: envSync,
          message: verification.verified
            ? "Server restarted and verified on port " + newPort
            : "Server restarted, port verification warning",
        };
      }
    }

    return {
      statusCode: 400,
      ok: false,
      error: "No configurable ecosystem.config.js, CLI --port argument, or .env SERVER_PORT was found for this process.",
    };
  }

  async function gitPullProcess(rawId) {
    if (rawId === undefined || rawId === null || !/^\d+$/.test(String(rawId).trim())) {
      return { statusCode: 400, ok: false, error: "Invalid process ID" };
    }

    const pmId = Number(rawId);
    const descList = await pm2Describe(pmId);
    const proc = descList[0];
    if (!proc) {
      return { statusCode: 404, ok: false, error: "Process not found" };
    }

    const ecoMatch = findProcessEcosystem(proc, baseDir);
    const processDir = resolveProcessDir(proc, ecoMatch);
    if (!hasGitRepo(processDir)) {
      return {
        statusCode: 400,
        ok: false,
        error: "No git repository found in this server folder.",
      };
    }

    return new Promise(function (resolve) {
      try {
        execFileFn(
          "git",
          ["pull"],
          {
            cwd: processDir,
            timeout: 30000,
            env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: "0" }),
          },
          function (err, stdout, stderr) {
            const outText = typeof stdout === "string" ? stdout.trim() : "";
            const errText = typeof stderr === "string" ? stderr.trim() : "";
            const combined = [outText, errText].filter(Boolean).join("\n");

            if (err) {
              const message =
                err.killed || err.signal === "SIGTERM"
                  ? "git pull timed out after 30s"
                  : errText || outText || err.message || "git pull failed";
              resolve({
                statusCode: 500,
                ok: false,
                pm_id: pmId,
                error: message,
                output: combined,
              });
              return;
            }

            resolve({
              statusCode: 200,
              ok: true,
              pm_id: pmId,
              message: outText || errText || "Git pull complete.",
              output: combined,
            });
          }
        );
      } catch (err) {
        resolve({
          statusCode: 500,
          ok: false,
          pm_id: pmId,
          error: err.message || "git pull failed",
          output: "",
        });
      }
    });
  }

  return {
    collectLivePortMap: collectLivePortMap,
    pm2List: pm2List,
    pm2Describe: pm2Describe,
    pm2StartApp: pm2StartApp,
    pm2RestartProcess: pm2RestartProcess,
    restartProcess: restartProcess,
    pm2StopProcess: pm2StopProcess,
    pm2DeleteProcess: pm2DeleteProcess,
    getPm2Data: getPm2Data,
    getUsedPorts: getUsedPorts,
    verifyProcessPort: verifyProcessPort,
    validateNewServer: validateNewServer,
    inspectExistingEcosystem: inspectExistingEcosystem,
    createServerWithNewConfig: createServerWithNewConfig,
    createServerWithExistingConfig: createServerWithExistingConfig,
    changeActiveServerPort: changeActiveServerPort,
    gitPullProcess: gitPullProcess,
  };
}

module.exports = {
  PORT_ENV_KEYS: PORT_ENV_KEYS,
  parsePort: parsePort,
  resolveSafePath: resolveSafePath,
  parseAddressPort: parseAddressPort,
  parseSsOutput: parseSsOutput,
  parseNetstatOutput: parseNetstatOutput,
  parsePsTreeOutput: parsePsTreeOutput,
  collectDescendantPids: collectDescendantPids,
  extractPortFromArgs: extractPortFromArgs,
  replacePortInArgs: replacePortInArgs,
  inspectEnvFile: inspectEnvFile,
  upsertEnvPort: upsertEnvPort,
  readFullEcosystem: readFullEcosystem,
  findAppInEcosystem: findAppInEcosystem,
  formatEcosystemContent: formatEcosystemContent,
  writeNewEcosystem: writeNewEcosystem,
  updateEcosystemPort: updateEcosystemPort,
  findProcessEcosystem: findProcessEcosystem,
  resolveProcessDir: resolveProcessDir,
  hasGitRepo: hasGitRepo,
  inspectServerScriptForPort: inspectServerScriptForPort,
  pickEnvPort: pickEnvPort,
  resolveProcessPort: resolveProcessPort,
  createPm2Manager: createPm2Manager,
};
