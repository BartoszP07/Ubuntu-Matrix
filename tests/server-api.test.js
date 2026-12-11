const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Duplex, PassThrough } = require("node:stream");
const vm = require("node:vm");
const express = require("express");

const { createApp } = require("../server/server");
const {
  createLlamaManager,
  discoverVaultModels,
  parseParameterBillions,
} = require("../server/llama-manager");
const {
  readFullEcosystem,
  inspectEnvFile,
  extractPortFromArgs,
} = require("../server/pm2-manager");

/**
 * In-memory fake PM2 + socket table for safe, fast HTTP API tests without touching real PM2.
 */
function createFakePm2Env() {
  const processes = [];
  const socketsByPid = new Map();
  let nextPmId = 10;
  let nextPid = 50000;
  let disconnectCalled = false;
  let failNextStart = false;
  let ignoreEnvPortApps = new Set();
  let crashOnStartApps = new Set();
  const gitCalls = [];
  const startCalls = [];
  const restartCalls = [];
  let gitHandler = (_args, _opts, cb) => cb(null, "Already up to date.\n", "");

  function buildExecFile() {
    return function fakeExecFile(cmd, args, opts, cb) {
      if (cmd === "git") {
        gitCalls.push({ args, opts });
        gitHandler(args, opts, cb);
        return;
      }
      if (cmd === "ss") {
        const lines = ["State Recv-Q Send-Q Local Address:Port Peer Address:PortProcess"];
        for (const [pid, ports] of socketsByPid.entries()) {
          for (const port of ports) {
            lines.push(`LISTEN 0 511 127.0.0.1:${port} 0.0.0.0:* users:(("node",pid=${pid},fd=20))`);
          }
        }
        cb(null, lines.join("\n"));
        return;
      }
      if (cmd === "ps") {
        const psLines = processes
          .filter((p) => p.pid > 0)
          .map((p) => `${p.pid} 1`);
        cb(null, psLines.join("\n"));
        return;
      }
      if (cmd === "netstat") {
        const lines = ["  Proto  Local Address          Foreign Address        State           PID"];
        for (const [pid, ports] of socketsByPid.entries()) {
          for (const port of ports) {
            lines.push(`  TCP    127.0.0.1:${port}      0.0.0.0:0              LISTENING       ${pid}`);
          }
        }
        cb(null, lines.join("\n"));
        return;
      }
      cb(null, "");
    };
  }

  function applyRunningPort(proc) {
    if (proc.pid > 0) {
      socketsByPid.delete(proc.pid);
    }

    if (crashOnStartApps.has(proc.name)) {
      proc.pid = 0;
      proc.pm2_env.status = "errored";
      return;
    }

    proc.pid = ++nextPid;
    proc.pm2_env.status = "online";
    proc.pm2_env.pm_uptime = Date.now();

    if (ignoreEnvPortApps.has(proc.name)) {
      socketsByPid.set(proc.pid, [9999]);
      return;
    }

    const argPort = extractPortFromArgs(proc.pm2_env.args);
    const envObj = proc.pm2_env.env || {};
    const envPort = proc.name === "Library-Public"
      ? envObj.PUBLIC_PORT
      : (envObj.SERVER_PORT || envObj.PUBLIC_PORT || null);

    const chosenPort = argPort || (envPort ? Number(envPort) : null);
    if (chosenPort) {
      socketsByPid.set(proc.pid, [chosenPort]);
    }
  }

  const fakePm2 = {
    disconnect() {
      disconnectCalled = true;
    },
    list(cb) {
      cb(null, processes);
    },
    describe(idOrName, cb) {
      const matched = processes.filter((p) =>
        typeof idOrName === "number" || /^\d+$/.test(String(idOrName))
          ? p.pm_id === Number(idOrName)
          : p.name === idOrName
      );
      cb(null, matched);
    },
    start(appConfig, opts, cb) {
      if (typeof opts === "function") {
        cb = opts;
        opts = undefined;
      }
      startCalls.push({ appConfig: JSON.parse(JSON.stringify(appConfig)), opts });
      if (failNextStart) {
        failNextStart = false;
        cb(new Error("Simulated PM2 start failure"));
        return;
      }

      let proc = processes.find((p) => p.name === appConfig.name);
      if (!proc) {
        const cwd = appConfig.cwd || process.cwd();
        const execPath = path.isAbsolute(appConfig.script)
          ? appConfig.script
          : path.join(cwd, appConfig.script);
        proc = {
          name: appConfig.name,
          pm_id: nextPmId++,
          pid: 0,
          monit: { cpu: 1, memory: 20 * 1024 * 1024 },
          pm2_env: {
            status: "launching",
            pm_cwd: cwd,
            pm_exec_path: execPath,
            args: appConfig.args || [],
            env: Object.assign({}, appConfig.env || {}),
            pm_uptime: Date.now(),
          },
        };
        processes.push(proc);
      } else {
        proc.pm2_env.env = Object.assign({}, proc.pm2_env.env, appConfig.env || {});
        if (appConfig.args !== undefined) {
          proc.pm2_env.args = appConfig.args;
        }
      }

      applyRunningPort(proc);
      cb(null, [proc]);
    },
    restart(id, opts, cb) {
      if (typeof opts === "function") {
        cb = opts;
        opts = undefined;
      }
      restartCalls.push({ id: Number(id), opts: opts ? JSON.parse(JSON.stringify(opts)) : undefined });
      if (failNextStart) {
        failNextStart = false;
        cb(new Error("Simulated PM2 restart failure"));
        return;
      }

      const proc = processes.find((p) => p.pm_id === Number(id));
      if (!proc) {
        cb(new Error("Process not found"));
        return;
      }

      if (opts && Array.isArray(opts.args)) {
        proc.pm2_env.args = opts.args;
      }
      if (opts && opts.updateEnv === true && process.env.SERVER_PORT !== undefined) {
        proc.pm2_env.env.SERVER_PORT = String(process.env.SERVER_PORT);
      }

      applyRunningPort(proc);
      cb(null, [proc]);
    },
    stop(id, cb) {
      const proc = processes.find((p) => p.pm_id === Number(id));
      if (!proc) {
        cb(new Error("Process not found"));
        return;
      }
      if (proc.pid > 0) {
        socketsByPid.delete(proc.pid);
      }
      proc.pid = 0;
      proc.pm2_env.status = "stopped";
      cb(null, [proc]);
    },
    delete(id, cb) {
      const idx = processes.findIndex((p) => p.pm_id === Number(id));
      if (idx === -1) {
        cb(new Error("Process not found"));
        return;
      }
      const proc = processes[idx];
      if (proc.pid > 0) {
        socketsByPid.delete(proc.pid);
      }
      processes.splice(idx, 1);
      cb(null, []);
    },
  };

  return {
    processes,
    socketsByPid,
    fakePm2,
    execFile: buildExecFile(),
    wasDisconnectCalled: () => disconnectCalled,
    setFailNextStart: (val) => {
      failNextStart = val;
    },
    addIgnoreEnvPortApp: (name) => ignoreEnvPortApps.add(name),
    addCrashOnStartApp: (name) => crashOnStartApps.add(name),
    gitCalls,
    startCalls,
    restartCalls,
    setGitHandler: (fn) => {
      gitHandler = fn;
    },
  };
}

/**
 * Dispatches an HTTP request directly into the Express app without opening a TCP socket.
 */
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

test("API integration: get-pm2-data, process controls, create new ecosystem, create existing with override, and change-server-port", async (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ubuntu-matrix-api-"));
  const env = createFakePm2Env();

  // Seed realistic existing processes matching Ubuntu server edge cases
  const libDir = path.join(baseDir, "Library-Notifications");
  const libPublicDir = path.join(libDir, "public-app");
  const autoClipperDir = path.join(baseDir, "auto-clipper");
  fs.mkdirSync(path.join(libDir, "server"), { recursive: true });
  fs.mkdirSync(libPublicDir, { recursive: true });
  fs.mkdirSync(path.join(autoClipperDir, ".git"), { recursive: true });

  fs.writeFileSync(
    path.join(libPublicDir, "ecosystem.config.js"),
    `module.exports = { apps: [{ name: "Library-Public", script: "public-app/server.js", cwd: ${JSON.stringify(libDir)}, env: { NODE_ENV: "production", PUBLIC_PORT: "3004", PRIVATE_PORT: "3001" } }] };`,
    "utf8"
  );
  fs.writeFileSync(path.join(libDir, ".env"), "SERVER_PORT=3001\nPUBLIC_PORT=3004\n", "utf8");

  fs.writeFileSync(
    path.join(autoClipperDir, "ecosystem.config.js"),
    `module.exports = { apps: [{ name: "Auto-Clipper", script: ".venv/bin/python", interpreter: "none", args: "-m src.dashboard", cwd: ${JSON.stringify(autoClipperDir)}, kill_timeout: 5000, env: { SERVER_PORT: "3005", WHISPER_DEVICE: "cpu" } }] };`,
    "utf8"
  );
  fs.writeFileSync(path.join(autoClipperDir, ".env"), "SERVER_PORT=3005\n", "utf8");

  env.processes.push(
    {
      name: "Library-Public",
      pm_id: 5,
      pid: 4150552,
      monit: { cpu: 0.2, memory: 90 * 1024 * 1024 },
      pm2_env: {
        status: "online",
        pm_cwd: libDir,
        pm_exec_path: path.join(libPublicDir, "server.js"),
        env: { PUBLIC_PORT: "3004", PRIVATE_PORT: "3001", SERVER_PORT: "2000" },
        pm_uptime: Date.now() - 10000,
      },
    },
    {
      name: "Auto-Clipper",
      pm_id: 6,
      pid: 4150559,
      monit: { cpu: 0, memory: 27 * 1024 * 1024 },
      pm2_env: {
        status: "online",
        pm_cwd: autoClipperDir,
        pm_exec_path: path.join(autoClipperDir, ".venv/bin/python"),
        args: "-m src.dashboard",
        env: { SERVER_PORT: "3005", WHISPER_DEVICE: "cpu" },
        pm_uptime: Date.now() - 10000,
      },
    },
    {
      name: "piper-tts",
      pm_id: 8,
      pid: 4150566,
      monit: { cpu: 0, memory: 500 * 1024 * 1024 },
      pm2_env: {
        status: "online",
        pm_cwd: path.join(baseDir, "piper-tts"),
        pm_exec_path: "/usr/bin/python3",
        args: ["-m", "piper.http_server", "--host", "127.0.0.1", "--port", "5000"],
        env: {},
        pm_uptime: Date.now() - 10000,
      },
    }
  );
  env.socketsByPid.set(4150552, [3004]);
  env.socketsByPid.set(4150559, [3005]);
  env.socketsByPid.set(4150566, [5000]);

  const app = createApp({
    pm2: env.fakePm2,
    baseDir: baseDir,
    execFile: env.execFile,
    platform: "linux",
    dashboardPort: 2000,
    dashboardPid: 999999,
    verifyTimeoutMs: 600,
    verifyIntervalMs: 50,
    enableSysinfo: false,
    minecraftRouter: express.Router(),
  });

  const prevServerPort = process.env.SERVER_PORT;
  process.env.SERVER_PORT = "2000";

  t.after(() => {
    if (prevServerPort === undefined) {
      delete process.env.SERVER_PORT;
    } else {
      process.env.SERVER_PORT = prevServerPort;
    }
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  // 1. Live port reporting fixes Library-Public (3004, not 2000) and piper-tts (5000, not N/A)
  const listRes = await invokeApp(app, "GET", "/api/get-pm2-data");
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  const libItem = listData.find((p) => p.name === "Library-Public");
  const autoItem = listData.find((p) => p.name === "Auto-Clipper");
  const piperItem = listData.find((p) => p.name === "piper-tts");
  assert.equal(libItem.port, "3004");
  assert.equal(libItem.port_source, "live");
  assert.equal(libItem.has_git, false);
  assert.equal(autoItem.has_git, true);
  assert.equal(piperItem.port, "5000");
  assert.equal(piperItem.port_source, "live");
  assert.equal(piperItem.has_git, false);

  // 2. Process control endpoints return JSON immediately without hanging, and reject invalid IDs
  const badIdRes = await invokeApp(app, "POST", "/api/process/abc/stop");
  assert.equal(badIdRes.status, 400);

  const badGitIdRes = await invokeApp(app, "POST", "/api/process/abc/git-pull");
  assert.equal(badGitIdRes.status, 400);

  const noGitRes = await invokeApp(app, "POST", "/api/process/5/git-pull");
  assert.equal(noGitRes.status, 400);

  const gitOkRes = await invokeApp(app, "POST", "/api/process/6/git-pull");
  assert.equal(gitOkRes.status, 200);
  const gitOkJson = await gitOkRes.json();
  assert.equal(gitOkJson.ok, true);
  assert.equal(gitOkJson.message, "Already up to date.");
  assert.equal(env.gitCalls.length, 1);
  assert.equal(env.gitCalls[0].opts.cwd, autoClipperDir);

  env.setGitHandler((_args, _opts, cb) => {
    cb(new Error("Command failed"), "", "fatal: could not read from remote repository");
  });
  const gitErrRes = await invokeApp(app, "POST", "/api/process/6/git-pull");
  assert.equal(gitErrRes.status, 500);
  const gitErrJson = await gitErrRes.json();
  assert.equal(gitErrJson.ok, false);
  assert.match(gitErrJson.error, /could not read from remote repository/);

  const stopRes = await invokeApp(app, "POST", "/api/process/8/stop");
  assert.equal(stopRes.status, 200);
  assert.equal((await stopRes.json()).ok, true);

  // Restarting a non-ecosystem process (piper-tts) must not pass updateEnv: true or inject SERVER_PORT=2000
  const restartRes = await invokeApp(app, "POST", "/api/process/8/restart");
  assert.equal(restartRes.status, 200);
  const restartJson = await restartRes.json();
  assert.equal(restartJson.ok, true);
  assert.equal(restartJson.mode, "pm2");
  const lastPiperRestart = env.restartCalls[env.restartCalls.length - 1];
  assert.equal(lastPiperRestart.id, 8);
  assert.equal(lastPiperRestart.opts, undefined);
  assert.equal(env.processes.find((p) => p.pm_id === 8).pm2_env.env.SERVER_PORT, undefined);

  // Restarting an ecosystem-backed process heals a poisoned SERVER_PORT=2000 from its ecosystem.config.js
  const autoProc = env.processes.find((p) => p.pm_id === 6);
  autoProc.pm2_env.env.SERVER_PORT = "2000";
  const ecoRestartRes = await invokeApp(app, "POST", "/api/process/6/restart");
  assert.equal(ecoRestartRes.status, 200);
  const ecoRestartJson = await ecoRestartRes.json();
  assert.equal(ecoRestartJson.ok, true);
  assert.equal(ecoRestartJson.mode, "ecosystem");
  assert.equal(autoProc.pm2_env.env.SERVER_PORT, "3005");
  assert.deepEqual(env.socketsByPid.get(autoProc.pid), [3005]);

  // Missing process ID returns 404
  const missingRestartRes = await invokeApp(app, "POST", "/api/process/999/restart");
  assert.equal(missingRestartRes.status, 404);

  // 3. Create new server with new ecosystem config syncs .env, creates valid { apps: [...] }, starts & verifies
  const newAppDir = path.join(baseDir, "fresh-app");
  fs.mkdirSync(path.join(newAppDir, "server"), { recursive: true });
  fs.writeFileSync(path.join(newAppDir, "server/index.js"), "const p = process.env.SERVER_PORT;\n", "utf8");

  const valRes = await invokeApp(
    app,
    "GET",
    "/api/validate-server-dir?root=fresh-app&server_path=server/index.js&port=3400"
  );
  assert.equal(valRes.status, 200);
  const valJson = await valRes.json();
  assert.equal(valJson.can_create, true);

  const createNewRes = await invokeApp(app, "POST", "/api/create-new-server-config", {
    root: "fresh-app",
    server_path: "server/index.js",
    port: 3400,
  });
  assert.equal(createNewRes.status, 200);
  const createNewJson = await createNewRes.json();
  assert.equal(createNewJson.verified, true);
  assert.equal(createNewJson.actual_port, 3400);
  assert.equal(inspectEnvFile(newAppDir).value, "3400");
  const newEco = readFullEcosystem(path.join(newAppDir, "ecosystem.config.js"));
  assert.equal(newEco.apps[0].env.SERVER_PORT, "3400");

  // 4. Create server from existing ecosystem WITH port override keeps { apps: [...] } and updates .env
  const existingAppDir = path.join(baseDir, "existing-app");
  fs.mkdirSync(existingAppDir, { recursive: true });
  fs.writeFileSync(path.join(existingAppDir, "app.js"), "const p = process.env.SERVER_PORT;\n", "utf8");
  fs.writeFileSync(
    path.join(existingAppDir, "ecosystem.config.js"),
    `module.exports = { apps: [{ name: "existing-app", script: "app.js", cwd: ${JSON.stringify(existingAppDir)}, kill_timeout: 3000, env: { NODE_ENV: "production", SERVER_PORT: "3500", CUSTOM_FLAG: "keep-me" } }] };`,
    "utf8"
  );
  fs.writeFileSync(path.join(existingAppDir, ".env"), "SERVER_PORT=3500\n", "utf8");

  // Reject invalid override without modifying files
  const badOverrideRes = await invokeApp(app, "POST", "/api/create-new-server", {
    root: "existing-app",
    port: "3400", // already in use by fresh-app
  });
  assert.equal(badOverrideRes.status, 400);
  assert.equal(inspectEnvFile(existingAppDir).value, "3500");

  // Valid override updates both ecosystem (preserving apps[] & CUSTOM_FLAG) and .env
  const goodOverrideRes = await invokeApp(app, "POST", "/api/create-new-server", {
    root: "existing-app",
    port: 3555,
  });
  assert.equal(goodOverrideRes.status, 200);
  const goodOverrideJson = await goodOverrideRes.json();
  assert.equal(goodOverrideJson.verified, true);
  assert.equal(inspectEnvFile(existingAppDir).value, "3555");
  const updatedExistingEco = readFullEcosystem(path.join(existingAppDir, "ecosystem.config.js"));
  assert.equal(updatedExistingEco.apps[0].kill_timeout, 3000);
  assert.equal(updatedExistingEco.apps[0].env.CUSTOM_FLAG, "keep-me");
  assert.equal(updatedExistingEco.apps[0].env.SERVER_PORT, "3555");

  // 5. Change port on active Auto-Clipper (name != folder) preserves custom fields and updates .env
  const changeAutoRes = await invokeApp(app, "POST", "/api/change-server-port", {
    id: 6,
    root: "Auto-Clipper",
    port: 3055,
  });
  assert.equal(changeAutoRes.status, 200);
  const changeAutoJson = await changeAutoRes.json();
  assert.equal(changeAutoJson.verified, true);
  assert.equal(inspectEnvFile(autoClipperDir).value, "3055");
  const autoEcoAfter = readFullEcosystem(path.join(autoClipperDir, "ecosystem.config.js"));
  assert.equal(autoEcoAfter.apps[0].interpreter, "none");
  assert.equal(autoEcoAfter.apps[0].env.WHISPER_DEVICE, "cpu");
  assert.equal(autoEcoAfter.apps[0].env.SERVER_PORT, "3055");

  // 6. Change port on active Library-Public updates nested ecosystem PUBLIC_PORT + root .env
  const changeLibRes = await invokeApp(app, "POST", "/api/change-server-port", {
    id: 5,
    root: "Library-Public",
    port: 3044,
  });
  assert.equal(changeLibRes.status, 200);
  const changeLibJson = await changeLibRes.json();
  assert.equal(changeLibJson.verified, true);
  assert.equal(changeLibJson.port_key, "PUBLIC_PORT");
  assert.equal(inspectEnvFile(libDir, "PUBLIC_PORT").value, "3044");
  const libEcoAfter = readFullEcosystem(path.join(libPublicDir, "ecosystem.config.js"));
  assert.equal(libEcoAfter.apps[0].env.PUBLIC_PORT, "3044");

  // 7. Change port on active piper-tts updates CLI --port args via pm2.restart without updateEnv
  const changePiperRes = await invokeApp(app, "POST", "/api/change-server-port", {
    id: 8,
    root: "piper-tts",
    port: 5005,
  });
  assert.equal(changePiperRes.status, 200);
  const changePiperJson = await changePiperRes.json();
  assert.equal(changePiperJson.verified, true);
  assert.equal(changePiperJson.actual_port, 5005);
  const piperPortRestart = env.restartCalls[env.restartCalls.length - 1];
  assert.equal(piperPortRestart.opts.updateEnv, undefined);
  assert.equal(env.processes.find((p) => p.pm_id === 8).pm2_env.env.SERVER_PORT, undefined);

  // 7b. Change port on a .env-only process (no ecosystem.config.js, no CLI --port) applies new SERVER_PORT cleanly
  const envOnlyDir = path.join(baseDir, "env-only-app");
  fs.mkdirSync(envOnlyDir, { recursive: true });
  fs.writeFileSync(path.join(envOnlyDir, "server.js"), "const p = process.env.SERVER_PORT;\n", "utf8");
  fs.writeFileSync(path.join(envOnlyDir, ".env"), "SERVER_PORT=4100\n", "utf8");
  env.processes.push({
    name: "env-only-app",
    pm_id: 9,
    pid: 4150999,
    monit: { cpu: 0, memory: 20 * 1024 * 1024 },
    pm2_env: {
      status: "online",
      pm_cwd: envOnlyDir,
      pm_exec_path: path.join(envOnlyDir, "server.js"),
      env: { SERVER_PORT: "4100" },
      pm_uptime: Date.now() - 10000,
    },
  });
  env.socketsByPid.set(4150999, [4100]);

  const changeEnvOnlyRes = await invokeApp(app, "POST", "/api/change-server-port", {
    id: 9,
    root: "env-only-app",
    port: 4155,
  });
  assert.equal(changeEnvOnlyRes.status, 200);
  const changeEnvOnlyJson = await changeEnvOnlyRes.json();
  assert.equal(changeEnvOnlyJson.verified, true);
  assert.equal(changeEnvOnlyJson.actual_port, 4155);
  assert.equal(inspectEnvFile(envOnlyDir).value, "4155");
  assert.equal(env.processes.find((p) => p.pm_id === 9).pm2_env.env.SERVER_PORT, "4155");

  // 8. Rollback on PM2 start failure and never call pm2.disconnect()
  env.setFailNextStart(true);
  const rollbackRes = await invokeApp(app, "POST", "/api/change-server-port", {
    id: 6,
    root: "Auto-Clipper",
    port: 3066,
  });
  assert.equal(rollbackRes.status, 500);
  assert.equal(env.wasDisconnectCalled(), false);
  assert.equal(inspectEnvFile(autoClipperDir).value, "3055");
  assert.equal(readFullEcosystem(path.join(autoClipperDir, "ecosystem.config.js")).apps[0].env.SERVER_PORT, "3055");

  // 9. App ignoring SERVER_PORT reports verified: false with warning
  const stubbornDir = path.join(baseDir, "stubborn-app");
  fs.mkdirSync(stubbornDir, { recursive: true });
  fs.writeFileSync(path.join(stubbornDir, "server.js"), "app.listen(9999);\n", "utf8");
  env.addIgnoreEnvPortApp("stubborn-app");

  const stubbornRes = await invokeApp(app, "POST", "/api/create-new-server-config", {
    root: "stubborn-app",
    server_path: "server.js",
    port: 3777,
  });
  assert.equal(stubbornRes.status, 200);
  const stubbornJson = await stubbornRes.json();
  assert.equal(stubbornJson.verified, false);
  assert.equal(stubbornJson.actual_port, 9999);
  assert.match(stubbornJson.warning, /9999 instead of 3777/);

  // 10. App crashing on start returns 500 errored
  const crashDir = path.join(baseDir, "crash-app");
  fs.mkdirSync(crashDir, { recursive: true });
  fs.writeFileSync(path.join(crashDir, "server.js"), "process.exit(1);\n", "utf8");
  env.addCrashOnStartApp("crash-app");

  const crashRes = await invokeApp(app, "POST", "/api/create-new-server-config", {
    root: "crash-app",
    server_path: "server.js",
    port: 3888,
  });
  assert.equal(crashRes.status, 500);
  const crashJson = await crashRes.json();
  assert.equal(crashJson.verified, false);
  assert.match(crashJson.error, /errored/);
});

test("Matrix Helper API: discovers llm-vault GGUFs, manages llama-server lifecycle, and handles chat", async (t) => {
  const env = createFakePm2Env();
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ubuntu-matrix-vault-"));
  t.after(() => {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  });

  // Populate mock llm-vault: modelfiles (ignored), single GGUF + mmproj, 2-part sharded GGUF
  fs.mkdirSync(path.join(vaultDir, "modelfiles"), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, "modelfiles", "Modelfile"), "FROM foo\n", "utf8");

  const qwenDir = path.join(vaultDir, "qwen4-35b-a3b-abliterated");
  fs.mkdirSync(qwenDir, { recursive: true });
  fs.writeFileSync(path.join(qwenDir, "Qwen4-35B-A3B-Uncensored-i1-Q4_K_M.gguf"), "aaaa", "utf8");
  fs.writeFileSync(path.join(qwenDir, "mmproj-Qwen4-35B-A3B-Uncensored-BF16.gguf"), "bb", "utf8");

  const hermesDir = path.join(vaultDir, "hermes3-70b");
  fs.mkdirSync(hermesDir, { recursive: true });
  fs.writeFileSync(path.join(hermesDir, "Hermes-3-70B-Q4_K_M-00001-of-00002.gguf"), "12345", "utf8");
  fs.writeFileSync(path.join(hermesDir, "Hermes-3-70B-Q4_K_M-00002-of-00002.gguf"), "67890", "utf8");

  let spawnCalls = [];
  let spawnMode = "ok";
  let healthCalls = 0;
  let chatRequests = [];
  let execCalls = [];
  let chatMode = "echo";

  const fakeSpawn = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.exitCode = null;
    proc.signalCode = null;
    proc.killed = false;
    proc.kill = (sig) => {
      proc.killed = true;
      proc.signalCode = sig || "SIGTERM";
      proc.exitCode = 0;
      process.nextTick(() => proc.emit("exit", 0, sig || "SIGTERM"));
      return true;
    };
    spawnCalls.push({ cmd, args, proc });

    if (spawnMode === "enoent") {
      process.nextTick(() => {
        const err = new Error("spawn llama-server ENOENT");
        err.code = "ENOENT";
        proc.emit("error", err);
      });
    } else if (spawnMode === "crash") {
      process.nextTick(() => {
        proc.stderr.end("cuda error: out of memory");
        proc.exitCode = 1;
        proc.emit("exit", 1, null);
      });
    }
    return proc;
  };

  const fakeFetch = async (url, init = {}) => {
    if (url.endsWith("/health")) {
      if (spawnMode !== "ok") {
        return { ok: false, status: 503 };
      }
      healthCalls += 1;
      if (healthCalls === 1) {
        return { ok: false, status: 503 };
      }
      return { ok: true, status: 200 };
    }
    if (url.endsWith("/props")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          total_slots: 1,
          default_generation_settings: { n_ctx: 8192 },
        }),
      };
    }
    if (url.endsWith("/v1/chat/completions")) {
      const payload = JSON.parse(init.body);
      chatRequests.push(payload);
      const lastMsg = payload.messages[payload.messages.length - 1];

      if (payload.stream) {
        const encoder = new TextEncoder();
        const sseFrames = [];
        if (chatMode === "stream-tool" && lastMsg.role === "user") {
          sseFrames.push(
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_stream_1", type: "function", function: { name: "run_shell_", arguments: '{"command":"df ' } }] } }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "command", arguments: '-h /mnt/hdd"}' } }] } }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 150, completion_tokens: 12, total_tokens: 162 } })}\n\n`,
            "data: [DONE]\n\n"
          );
        } else {
          if (payload.chat_template_kwargs && payload.chat_template_kwargs.enable_thinking) {
            sseFrames.push(
              `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Checking disk output. " } }] })}\n\n`
            );
          }
          sseFrames.push(
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Streamed " } }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ delta: { content: `reply: ${lastMsg.content}` } }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 2780, completion_tokens: 42, total_tokens: 2822 } })}\n\n`,
            "data: [DONE]\n\n"
          );
        }

        const body = new ReadableStream({
          start(controller) {
            for (const frame of sseFrames) {
              controller.enqueue(encoder.encode(frame));
            }
            controller.close();
          },
        });
        return { ok: true, status: 200, body };
      }

      if (chatMode === "tool" && lastMsg.role === "user") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            usage: { prompt_tokens: 140, completion_tokens: 18, total_tokens: 158 },
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_df_1",
                      type: "function",
                      function: {
                        name: "run_shell_command",
                        arguments: JSON.stringify({ command: "df -h /mnt/hdd" }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }

      if (chatMode === "bad-tool-args" && lastMsg.role === "user") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            usage: { prompt_tokens: 140, completion_tokens: 12, total_tokens: 152 },
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_bad_1",
                      type: "function",
                      function: {
                        name: "run_shell_command",
                        arguments: "{not-json",
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          usage: { prompt_tokens: 120, completion_tokens: 15, total_tokens: 135 },
          choices: [{ message: { content: `Reply to: ${lastMsg.content}` } }],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const helperConfigPath = path.join(vaultDir, "helper-config.json");

  const app = createApp({
    pm2: env.fakePm2,
    execFile: env.execFile,
    enableSysinfo: false,
    minecraftRouter: express.Router(),
    llamaVaultDir: vaultDir,
    llamaConfigPath: helperConfigPath,
    llamaBin: "/usr/local/bin/llama-server",
    llamaPort: 8099,
    llamaContextSize: 8192,
    llamaStartTimeoutMs: 2000,
    llamaIdleTimeoutMs: 80,
    llamaHealthIntervalMs: 10,
    llamaExecCommand: async (command) => {
      execCalls.push(command);
      return "/dev/sda1  466G  150G  316G  33% /mnt/hdd";
    },
    fetch: fakeFetch,
    spawn: fakeSpawn,
  });

  t.after(async () => {
    await app.locals.llamaManager.stopServer();
  });

  // 1. Discovers and sorts vault models, pairs mmproj, collapses shards, skips modelfiles/
  const listRes = await invokeApp(app, "GET", "/api/helper/models");
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.active_model, null);
  assert.equal(listJson.default_model, null);
  assert.equal(listJson.context_size, 8192);
  assert.deepEqual(
    listJson.models.map((m) => m.name),
    ["hermes3-70b", "qwen4-35b-a3b-abliterated"]
  );
  assert.equal(listJson.models[0].is_default, false);
  assert.equal(listJson.models[1].is_default, false);
  assert.equal(listJson.models[0].size, 10);
  assert.equal(listJson.models[0].quantization_level, "Q4_K_M");
  assert.equal(listJson.models[0].parameter_billions, 70);
  assert.equal(listJson.models[0].has_mmproj, false);
  assert.equal(listJson.models[1].size, 4);
  assert.equal(listJson.models[1].quantization_level, "Q4_K_M");
  assert.equal(listJson.models[1].parameter_billions, 35);
  assert.equal(listJson.models[1].has_mmproj, true);

  // 1b. Default model validation and persistence
  for (const [badDefault, expectedStatus] of [
    [{ model: "" }, 400],
    [{ model: "gemini-3.5-flash-lite" }, 400],
    [{ model: "../etc/passwd" }, 404],
    [{ model: "nonexistent-model" }, 404],
  ]) {
    const badDefaultRes = await invokeApp(app, "POST", "/api/helper/default-model", badDefault);
    assert.equal(badDefaultRes.status, expectedStatus);
  }

  const setDefaultRes = await invokeApp(app, "POST", "/api/helper/default-model", {
    model: "qwen4-35b-a3b-abliterated",
  });
  assert.equal(setDefaultRes.status, 200);
  assert.deepEqual(await setDefaultRes.json(), { default_model: "qwen4-35b-a3b-abliterated" });
  assert.deepEqual(JSON.parse(fs.readFileSync(helperConfigPath, "utf8")), {
    default_model: "qwen4-35b-a3b-abliterated",
  });

  const listAfterDefault = await (await invokeApp(app, "GET", "/api/helper/models")).json();
  assert.equal(listAfterDefault.default_model, "qwen4-35b-a3b-abliterated");
  assert.equal(listAfterDefault.models[0].is_default, false);
  assert.equal(listAfterDefault.models[1].is_default, true);

  const changeDefaultRes = await invokeApp(app, "POST", "/api/helper/default-model", {
    model: "hermes3-70b",
  });
  assert.equal(changeDefaultRes.status, 200);
  const listAfterChange = await (await invokeApp(app, "GET", "/api/helper/models")).json();
  assert.equal(listAfterChange.default_model, "hermes3-70b");
  assert.equal(listAfterChange.models[0].is_default, true);
  assert.equal(listAfterChange.models[1].is_default, false);

  // 2. Rejects empty prompt, missing model, Gemini names, unknown model / traversal without spawning
  for (const [badPayload, expectedStatus] of [
    [{ prompt: "", model: "hermes3-70b" }, 400],
    [{ prompt: "hello", model: "" }, 400],
    [{ prompt: "hello", model: "gemini-3.5-flash-lite" }, 400],
    [{ prompt: "hello", model: "../etc/passwd" }, 404],
    [{ prompt: "hello", model: "nonexistent-model" }, 404],
  ]) {
    const badRes = await invokeApp(app, "POST", "/api/send-prompt", badPayload);
    assert.equal(badRes.status, expectedStatus);
  }
  assert.equal(spawnCalls.length, 0);

  // 3. Spawns llama-server with --mmproj, waits for /health (503 -> 200), and answers prompt
  const firstRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "Check disks",
    model: "qwen4-35b-a3b-abliterated",
    session_id: "matrix_1",
  });
  assert.equal(firstRes.status, 200);
  assert.deepEqual(await firstRes.json(), {
    message: "Reply to: Check disks",
    model: "qwen4-35b-a3b-abliterated",
    usage: { prompt_tokens: 120, completion_tokens: 15, total_tokens: 135 },
    context_size: 8192,
  });
  assert.deepEqual(chatRequests[0].chat_template_kwargs, { enable_thinking: false });
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].cmd, "/usr/local/bin/llama-server");
  assert.deepEqual(spawnCalls[0].args, [
    "-m",
    path.join(qwenDir, "Qwen4-35B-A3B-Uncensored-i1-Q4_K_M.gguf"),
    "--host",
    "127.0.0.1",
    "--port",
    "8099",
    "-c",
    "8192",
    "-np",
    "1",
    "--jinja",
    "--mmproj",
    path.join(qwenDir, "mmproj-Qwen4-35B-A3B-Uncensored-BF16.gguf"),
  ]);

  // 4. Same model + same session keeps multi-turn history without respawning
  const secondRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "And memory?",
    model: "qwen4-35b-a3b-abliterated",
    session_id: "matrix_1",
  });
  assert.equal(secondRes.status, 200);
  assert.equal(spawnCalls.length, 1);
  assert.equal(chatRequests[1].messages.length, 4); // system + user1 + assistant1 + user2

  // 4b. Tool calling executes run_shell_command and feeds result back to llama-server
  chatMode = "tool";
  const toolRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "Check HDD free space",
    model: "qwen4-35b-a3b-abliterated",
    session_id: "matrix_tool",
  });
  assert.equal(toolRes.status, 200);
  assert.deepEqual(execCalls, ["df -h /mnt/hdd"]);
  const lastToolReq = chatRequests[chatRequests.length - 1];
  const toolMsg = lastToolReq.messages.find((m) => m.role === "tool");
  assert.equal(toolMsg.tool_call_id, "call_df_1");
  assert.match(toolMsg.content, /316G.*\/mnt\/hdd/);
  assert.match((await toolRes.json()).message, /316G/);

  // 4c. Malformed tool arguments return an error string to the model instead of crashing
  chatMode = "bad-tool-args";
  const badToolRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "Trigger malformed args",
    model: "qwen4-35b-a3b-abliterated",
    session_id: "matrix_tool",
  });
  assert.equal(badToolRes.status, 200);
  assert.equal(execCalls.length, 1);
  assert.match((await badToolRes.json()).message, /Invalid JSON arguments/);
  chatMode = "echo";

  // 4d. Streaming SSE with enable_thinking: true and incremental tool calls
  chatMode = "stream-tool";
  const streamRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "Stream disk check",
    model: "qwen4-35b-a3b-abliterated",
    session_id: "matrix_stream",
    stream: true,
    enable_thinking: true,
  });
  assert.equal(streamRes.status, 200);
  const sseEvents = streamRes.text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5).trim()));
  assert.ok(sseEvents.some((e) => e.type === "status" && e.status === "generating"));
  assert.ok(sseEvents.some((e) => e.type === "tool" && e.command === "df -h /mnt/hdd"));
  assert.ok(sseEvents.some((e) => e.type === "reasoning" && e.delta.includes("Checking disk")));
  const tokenText = sseEvents
    .filter((e) => e.type === "token")
    .map((e) => e.delta)
    .join("");
  assert.match(tokenText, /Streamed reply: .*316G/);
  const doneEvent = sseEvents.find((e) => e.type === "done");
  assert.ok(doneEvent);
  assert.deepEqual(doneEvent.usage, {
    prompt_tokens: 2780,
    completion_tokens: 42,
    total_tokens: 2822,
  });
  assert.equal(doneEvent.context_size, 8192);
  assert.deepEqual(chatRequests[chatRequests.length - 1].chat_template_kwargs, {
    enable_thinking: true,
  });
  chatMode = "echo";

  // 5. Switching models stops previous llama-server and spawns new shard 00001
  const switchRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "Switch model",
    model: "hermes3-70b",
    session_id: "matrix_1",
  });
  assert.equal(switchRes.status, 200);
  assert.equal(spawnCalls[0].proc.killed, true);
  assert.equal(spawnCalls.length, 2);
  assert.equal(
    spawnCalls[1].args[1],
    path.join(hermesDir, "Hermes-3-70B-Q4_K_M-00001-of-00002.gguf")
  );

  // 6. Idle timeout stops active server automatically
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(spawnCalls[1].proc.killed, true);

  // 7. Fails cleanly on ENOENT and early crash
  spawnMode = "enoent";
  const enoentRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "hi",
    model: "hermes3-70b",
  });
  assert.equal(enoentRes.status, 500);
  assert.match((await enoentRes.json()).error, /llama-server/);

  spawnMode = "crash";
  const crashSpawnRes = await invokeApp(app, "POST", "/api/send-prompt", {
    prompt: "hi",
    model: "hermes3-70b",
  });
  assert.equal(crashSpawnRes.status, 500);
  assert.match((await crashSpawnRes.json()).error, /out of memory/);

  // 8. Missing vaultDir returns 503
  const missingVaultApp = createApp({
    pm2: env.fakePm2,
    execFile: env.execFile,
    enableSysinfo: false,
    minecraftRouter: express.Router(),
    llamaVaultDir: path.join(vaultDir, "does-not-exist"),
  });
  const missingRes = await invokeApp(missingVaultApp, "GET", "/api/helper/models");
  assert.equal(missingRes.status, 503);
  assert.deepEqual((await missingRes.json()).models, []);

  // 9. Default contextSize is 16384 and shutdownLlama does not reference an undefined llamaManager
  const defaultManager = createLlamaManager({ vaultDir });
  assert.equal(defaultManager.listModels().context_size, 16384);
  const serverSource = fs.readFileSync(path.join(__dirname, "../server/server.js"), "utf8");
  assert.doesNotMatch(serverSource, /const shutdownLlama[\s\S]*?llamaManager\.stopServer/);
});

test("parseParameterBillions and client model grouping/sorting handle text and image models", () => {
  const cases = [
    ["gemma4-e4b-abliterated", 4],
    ["llama3.1-8b-abliterated", 8],
    ["qwen3.5-9b-uncensored", 9],
    ["qwen3-14b-abliterated", 14],
    ["qwen4-35b-a3b-abliterated", 35],
    ["hermes3-70b", 70],
    ["mixtral-8x7b", 56],
    ["smollm2-360m", 0.36],
    ["kimi-k2-1t", 1000],
    ["Q4_K_M", null],
    ["model-4bit", null],
  ];

  for (const [input, expected] of cases) {
    assert.equal(parseParameterBillions(input), expected, `Failed for ${input}`);
  }

  // Extract pure client sorting/formatting helpers from client/scripts/helper.js
  const helperSrc = fs.readFileSync(
    path.join(__dirname, "..", "client", "scripts", "helper.js"),
    "utf8"
  );
  const helperNames = [
    "parseClientParameterBillions",
    "getModelParameterInfo",
    "formatParameterBadge",
    "compareModelsByParameters",
    "groupAndSortModels",
  ];
  const sandbox = {};
  vm.createContext(sandbox);
  for (const fnName of helperNames) {
    const match = helperSrc.match(new RegExp(`function ${fnName}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}`));
    assert.ok(match, `${fnName} should exist in client/scripts/helper.js`);
    vm.runInContext(match[0], sandbox);
  }

  const inputModels = [
    { name: "hermes3-70b", kind: "text", size: 39.6e9, parameter_billions: 70 },
    { name: "dreamshaper-xl", kind: "image", architecture: "SDXL", size: 6.5e9, parameter_billions: 2.6, parameter_estimated: true },
    { name: "custom-model-b", kind: "text", size: 2e9, parameter_billions: null },
    { name: "custom-model-a", kind: "text", size: 2e9, parameter_billions: null },
    { name: "custom-model-small", kind: "text", size: 1e9, parameter_billions: null },
    { name: "flux-dev", kind: "image", architecture: "SD", size: 11e9, parameter_billions: 12, parameter_estimated: true },
    { name: "gemma4-e4b-abliterated", kind: "text", size: 4.9e9, parameter_billions: 4 },
    { name: "smollm2-360m", kind: "text", size: 0.4e9, parameter_billions: 0.36 },
    { name: "sd-turbo", kind: "image", architecture: "SD", size: 2.1e9, parameter_billions: 0.9, parameter_estimated: true },
    { name: "kimi-k2-1t", kind: "text", size: 500e9, parameter_billions: 1000 },
    { name: "mixtral-8x7b", kind: "text", size: 26e9, parameter_billions: 56 },
    { name: "qwen3-14b-abliterated", kind: "text", size: 9.8e9, parameter_billions: 14 },
  ];

  const grouped = sandbox.groupAndSortModels(inputModels);
  assert.deepEqual(
    Array.from(grouped.text, (m) => m.name),
    [
      "smollm2-360m",
      "gemma4-e4b-abliterated",
      "qwen3-14b-abliterated",
      "mixtral-8x7b",
      "hermes3-70b",
      "kimi-k2-1t",
      "custom-model-small",
      "custom-model-a",
      "custom-model-b",
    ]
  );
  assert.deepEqual(
    Array.from(grouped.image, (m) => m.name),
    ["sd-turbo", "dreamshaper-xl", "flux-dev"]
  );

  assert.equal(sandbox.formatParameterBadge({ name: "smollm2-360m", parameter_billions: 0.36 }), "360M");
  assert.equal(sandbox.formatParameterBadge({ name: "gemma4-e4b-abliterated", parameter_billions: 4 }), "4B");
  assert.equal(sandbox.formatParameterBadge({ name: "kimi-k2-1t", parameter_billions: 1000 }), "1T");
  assert.equal(
    sandbox.formatParameterBadge({ name: "sd-turbo", kind: "image", architecture: "SD", parameter_billions: 0.9, parameter_estimated: true }),
    "~900M"
  );
  assert.equal(
    sandbox.formatParameterBadge({ name: "dreamshaper-xl", kind: "image", architecture: "SDXL", parameter_billions: 2.6, parameter_estimated: true }),
    "~2.6B"
  );
  assert.equal(sandbox.formatParameterBadge({ name: "custom-model", parameter_billions: null }), "");
});
