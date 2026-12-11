const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  parsePort,
  resolveSafePath,
  parseSsOutput,
  parseNetstatOutput,
  parsePsTreeOutput,
  collectDescendantPids,
  extractPortFromArgs,
  replacePortInArgs,
  inspectEnvFile,
  upsertEnvPort,
  readFullEcosystem,
  writeNewEcosystem,
  updateEcosystemPort,
  findProcessEcosystem,
  resolveProcessDir,
  hasGitRepo,
  resolveProcessPort,
  createPm2Manager,
} = require("../server/pm2-manager");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ubuntu-matrix-unit-"));
}

const SAMPLE_SS_OUTPUT = [
  "State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess",
  'LISTEN 0      511    127.0.0.1:3003     0.0.0.0:*        users:(("node /home/bpio",pid=3233330,fd=24))',
  'LISTEN 0      511    127.0.0.1:3001     0.0.0.0:*        users:(("node /home/bpio",pid=4150537,fd=24))',
  'LISTEN 0      511    100.111.172.20:3001 0.0.0.0:*       users:(("node /home/bpio",pid=4150537,fd=25))',
  'LISTEN 0      5      127.0.0.1:3005     0.0.0.0:*        users:(("python",pid=4150559,fd=4))',
  'LISTEN 0      5      100.111.172.20:3005 0.0.0.0:*       users:(("python",pid=4150559,fd=5))',
  'LISTEN 0      128    127.0.0.1:5000     0.0.0.0:*        users:(("python3",pid=4150566,fd=8))',
  'LISTEN 0      4096   127.0.0.1:20241    0.0.0.0:*',
  'LISTEN 0      511    *:2000             *:*              users:(("node /home/bpio",pid=453571,fd=28))',
  'LISTEN 0      511    *:3002             *:*              users:(("node /home/bpio",pid=4150538,fd=23))',
  'LISTEN 0      511    *:3000             *:*              users:(("node /home/bpio",pid=4150526,fd=23))',
  'LISTEN 0      511    *:3004             *:*              users:(("node /home/bpio",pid=4150552,fd=23))',
  'LISTEN 0      4096   [::]:3004          [::]:*           users:(("node /home/bpio",pid=4150552,fd=24))',
].join("\n");

test("parsePort validates integer boundaries, decimals, whitespace, and non-numeric strings", () => {
  assert.deepEqual(parsePort("1001"), { valid: true, port: 1001, error: null });
  assert.deepEqual(parsePort(" 65535 "), { valid: true, port: 65535, error: null });
  assert.equal(parsePort("1000").valid, false);
  assert.equal(parsePort("65536").valid, false);
  assert.equal(parsePort("3000.5").valid, false);
  assert.equal(parsePort("3000abc").valid, false);
  assert.equal(parsePort("").valid, false);
  assert.equal(parsePort(null).valid, false);
});

test("resolveSafePath prevents traversal and normalizes ~/ prefix", () => {
  const base = makeTempDir();
  try {
    const ok = resolveSafePath(base, "~/my-app");
    assert.equal(ok.valid, true);
    assert.equal(ok.fullPath, path.join(base, "my-app"));

    assert.equal(resolveSafePath(base, "../outside").valid, false);
    assert.equal(resolveSafePath(base, "/etc/passwd").valid, false);
    assert.equal(resolveSafePath(base, "").valid, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("parseSsOutput parses Linux ss -tlpn sockets including IPv4, IPv6, multi-interface, and unowned ports", () => {
  const parsed = parseSsOutput(SAMPLE_SS_OUTPUT);

  assert.deepEqual(parsed.pidToPorts.get(4150552), [3004]);
  assert.deepEqual(parsed.pidToPorts.get(4150566), [5000]);
  assert.deepEqual(parsed.pidToPorts.get(4150537), [3001]);
  assert.deepEqual(parsed.pidToPorts.get(4150559), [3005]);
  assert.deepEqual(parsed.pidToPorts.get(453571), [2000]);
  assert.equal(parsed.allListeningPorts.has(20241), true);
  assert.equal(parsed.allListeningPorts.has(3004), true);
  assert.equal(parsed.allListeningPorts.has(5000), true);
});

test("parseNetstatOutput parses Windows TCP LISTENING entries for IPv4 and IPv6", () => {
  const sample = [
    "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    0.0.0.0:2000           0.0.0.0:0              LISTENING       4100",
    "  TCP    127.0.0.1:5000         0.0.0.0:0              LISTENING       5200",
    "  TCP    [::]:3004              [::]:0                 LISTENING       6300",
    "  TCP    127.0.0.1:5000         127.0.0.1:54321        ESTABLISHED     5200",
  ].join("\n");

  const parsed = parseNetstatOutput(sample);
  assert.deepEqual(parsed.pidToPorts.get(4100), [2000]);
  assert.deepEqual(parsed.pidToPorts.get(5200), [5000]);
  assert.deepEqual(parsed.pidToPorts.get(6300), [3004]);
});

test("collectDescendantPids resolves child and grandchild PIDs safely even with cycles", () => {
  const tree = parsePsTreeOutput("100 1\n200 100\n300 200\n");
  tree.set(300, [100]);
  const family = collectDescendantPids(100, tree);
  assert.deepEqual(family.sort((a, b) => a - b), [100, 200, 300]);
});

test("extractPortFromArgs and replacePortInArgs handle CLI port flags cleanly", () => {
  const args = [
    "-m",
    "piper.http_server",
    "--host",
    "127.0.0.1",
    "--port",
    "5000",
    "--model",
    "/home/bpio07/piper-tts/en_GB-cori-high.onnx",
  ];
  assert.equal(extractPortFromArgs(args), 5000);

  const replaced = replacePortInArgs(args, 5055);
  assert.equal(replaced.updated, true);
  assert.equal(replaced.previousPort, 5000);
  assert.equal(extractPortFromArgs(replaced.args), 5055);

  const eqReplaced = replacePortInArgs("--port=5001 --verbose", 5002);
  assert.equal(eqReplaced.updated, true);
  assert.deepEqual(eqReplaced.args, ["--port=5002", "--verbose"]);
});

test("resolveProcessPort handles Library-Public collision, piper-tts CLI args, child processes, stopped apps, and N/A", () => {
  const ssParsed = parseSsOutput(SAMPLE_SS_OUTPUT);
  const psTree = parsePsTreeOutput("4150552 4150513\n4150566 4150513\n9000 1\n9001 9000\n");
  ssParsed.pidToPorts.set(9001, [4123]);

  const livePortInfo = {
    pidToPorts: ssParsed.pidToPorts,
    allListeningPorts: ssParsed.allListeningPorts,
    parentToChildren: psTree,
  };

  // Online Library-Public with leaked SERVER_PORT=2000 from Ubuntu-Matrix
  const libPublicOnline = {
    name: "Library-Public",
    pid: 4150552,
    pm_id: 5,
    pm2_env: {
      status: "online",
      env: { PUBLIC_PORT: "3004", PRIVATE_PORT: "3001", SERVER_PORT: "2000" },
    },
  };
  const resolvedLibOnline = resolveProcessPort(libPublicOnline, livePortInfo, { dashboardPort: 2000 });
  assert.equal(resolvedLibOnline.port, "3004");
  assert.equal(resolvedLibOnline.port_source, "live");

  // Stopped Library-Public without ecosystem file falls back to collision-aware env (3004, not 2000)
  const libPublicStopped = {
    name: "Library-Public",
    pid: 0,
    pm_id: 5,
    pm2_env: {
      status: "stopped",
      env: { PUBLIC_PORT: "3004", PRIVATE_PORT: "3001", SERVER_PORT: "2000" },
    },
  };
  const resolvedLibStopped = resolveProcessPort(libPublicStopped, livePortInfo, {
    dashboardPort: 2000,
    ecosystemMatch: null,
  });
  assert.equal(resolvedLibStopped.port, "3004");
  assert.equal(resolvedLibStopped.port_source, "env");

  // Online piper-tts without SERVER_PORT
  const piperOnline = {
    name: "piper-tts",
    pid: 4150566,
    pm_id: 8,
    pm2_env: {
      status: "online",
      args: ["-m", "piper.http_server", "--host", "127.0.0.1", "--port", "5000"],
      env: {},
    },
  };
  const resolvedPiperOnline = resolveProcessPort(piperOnline, livePortInfo, { dashboardPort: 2000 });
  assert.equal(resolvedPiperOnline.port, "5000");
  assert.equal(resolvedPiperOnline.port_source, "live");

  // Stopped piper-tts falls back to CLI --port
  const piperStopped = {
    name: "piper-tts",
    pid: 0,
    pm_id: 8,
    pm2_env: {
      status: "stopped",
      args: ["-m", "piper.http_server", "--host", "127.0.0.1", "--port", "5000"],
      env: {},
    },
  };
  const resolvedPiperStopped = resolveProcessPort(piperStopped, livePortInfo, { dashboardPort: 2000 });
  assert.equal(resolvedPiperStopped.port, "5000");
  assert.equal(resolvedPiperStopped.port_source, "args");

  // Wrapper PID whose child listens on 4123
  const wrapperProc = {
    name: "WrapperApp",
    pid: 9000,
    pm_id: 9,
    pm2_env: { status: "online", env: {} },
  };
  const resolvedWrapper = resolveProcessPort(wrapperProc, livePortInfo, { dashboardPort: 2000 });
  assert.equal(resolvedWrapper.port, "4123");
  assert.equal(resolvedWrapper.port_source, "live");

  // Stopped ED-Build-Day
  const edStopped = {
    name: "ED-Build-Day",
    pid: 0,
    pm_id: 7,
    pm2_env: { status: "stopped", env: { SERVER_PORT: "3006" } },
  };
  assert.equal(resolveProcessPort(edStopped, livePortInfo, { dashboardPort: 2000 }).port, "3006");

  // Process with no port anywhere
  const unknownProc = {
    name: "NoPortWorker",
    pid: 0,
    pm_id: 10,
    pm2_env: { status: "stopped", env: {} },
  };
  const resolvedNone = resolveProcessPort(unknownProc, livePortInfo, {
    dashboardPort: 2000,
    ecosystemMatch: null,
  });
  assert.equal(resolvedNone.port, "N/A");
  assert.equal(resolvedNone.port_source, "none");
});

test("inspectEnvFile and upsertEnvPort preserve comments, CRLF, and unrelated keys", () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(
      path.join(dir, ".env"),
      "# Header comment\r\nAPI_KEY=\"secret=123\"\r\nSERVER_PORT=3001\r\nOTHER=ok\r\n",
      "utf8"
    );

    const before = inspectEnvFile(dir, "SERVER_PORT");
    assert.equal(before.exists, true);
    assert.equal(before.has_key, true);
    assert.equal(before.value, "3001");
    assert.equal(before.port_valid, true);

    const updated = upsertEnvPort(dir, 3099, { key: "SERVER_PORT" });
    assert.equal(updated.updated, true);
    assert.equal(updated.previous_port, "3001");

    const content = fs.readFileSync(path.join(dir, ".env"), "utf8");
    assert.equal(content.includes("\r\n"), true);
    assert.equal(content.includes("# Header comment"), true);
    assert.equal(content.includes('API_KEY="secret=123"'), true);
    assert.equal(content.includes("SERVER_PORT=3099"), true);
    assert.equal(content.includes("OTHER=ok"), true);

    // Adding SERVER_PORT when missing from existing .env
    const dir2 = makeTempDir();
    try {
      fs.writeFileSync(path.join(dir2, ".env"), "FOO=bar\n", "utf8");
      const added = upsertEnvPort(dir2, 4100);
      assert.equal(added.added_key, true);
      assert.equal(inspectEnvFile(dir2).value, "4100");
      assert.equal(fs.readFileSync(path.join(dir2, ".env"), "utf8").includes("FOO=bar"), true);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("writeNewEcosystem and updateEcosystemPort preserve { apps: [...] } and custom fields", async () => {
  const dir = makeTempDir();
  try {
    const ecoPath = path.join(dir, "ecosystem.config.js");
    await writeNewEcosystem({
      name: "demo-app",
      script: path.join("server", "server.js"),
      cwd: dir,
      port: 3111,
      ecosystemPath: ecoPath,
    });

    const parsedNew = readFullEcosystem(ecoPath);
    assert.equal(Array.isArray(parsedNew.apps), true);
    assert.equal(parsedNew.apps[0].name, "demo-app");
    assert.equal(parsedNew.apps[0].env.SERVER_PORT, "3111");

    // Now test non-destructive update on an Auto-Clipper-style config
    const complexEcoPath = path.join(dir, "complex-ecosystem.config.js");
    fs.writeFileSync(
      complexEcoPath,
      [
        "module.exports = {",
        "  apps: [",
        "    {",
        '      name: "Auto-Clipper",',
        '      script: ".venv/bin/python",',
        '      interpreter: "none",',
        '      args: "-m src.dashboard",',
        "      cwd: __dirname,",
        "      kill_timeout: 5000,",
        '      max_memory_restart: "1500M",',
        "      env: {",
        '        SERVER_PORT: "3005",',
        '        WHISPER_DEVICE: "cpu",',
        '        WHISPER_COMPUTE_TYPE: "int8"',
        "      }",
        "    }",
        "  ]",
        "};",
      ].join("\n"),
      "utf8"
    );

    const res = await updateEcosystemPort(complexEcoPath, 3055, { appName: "Auto-Clipper" });
    assert.equal(res.portKey, "SERVER_PORT");
    assert.equal(res.previousPort, "3005");

    const after = readFullEcosystem(complexEcoPath);
    assert.equal(after.apps.length, 1);
    assert.equal(after.apps[0].interpreter, "none");
    assert.equal(after.apps[0].args, "-m src.dashboard");
    assert.equal(after.apps[0].kill_timeout, 5000);
    assert.equal(after.apps[0].max_memory_restart, "1500M");
    assert.equal(after.apps[0].env.WHISPER_DEVICE, "cpu");
    assert.equal(after.apps[0].env.SERVER_PORT, "3055");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("findProcessEcosystem distinguishes Library-Public nested config from parent Library-Notifications", () => {
  const baseDir = makeTempDir();
  try {
    const libRoot = path.join(baseDir, "Library-Notifications");
    const publicDir = path.join(libRoot, "public-app");
    fs.mkdirSync(path.join(libRoot, "server"), { recursive: true });
    fs.mkdirSync(publicDir, { recursive: true });

    fs.writeFileSync(
      path.join(libRoot, "ecosystem.config.js"),
      `module.exports = { apps: [{ name: "Library-Notifications", script: "server/server.js", cwd: ${JSON.stringify(libRoot)}, env: { SERVER_PORT: "3001" } }] };`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(publicDir, "ecosystem.config.js"),
      `module.exports = { apps: [{ name: "Library-Public", script: "public-app/server.js", cwd: ${JSON.stringify(libRoot)}, env: { PUBLIC_PORT: "3004" } }] };`,
      "utf8"
    );

    const match = findProcessEcosystem(
      {
        name: "Library-Public",
        pm2_env: {
          pm_cwd: libRoot,
          pm_exec_path: path.join(publicDir, "server.js"),
        },
      },
      baseDir
    );

    assert.ok(match);
    assert.equal(match.ecosystemPath, path.join(publicDir, "ecosystem.config.js"));
    assert.equal(match.envDir, libRoot);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test("validateNewServer and inspectExistingEcosystem enforce SERVER_PORT presence and sync", async () => {
  const baseDir = makeTempDir();
  try {
    const appDir = path.join(baseDir, "demo-service");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, "server.js"),
      "const port = process.env.SERVER_PORT || 3200;\n",
      "utf8"
    );

    const manager = createPm2Manager({
      baseDir: baseDir,
      pm2: {
        list: (cb) => cb(null, []),
        describe: (id, cb) => cb(null, []),
      },
      execFile: (cmd, args, opts, cb) => cb(null, ""),
      platform: "linux",
    });

    // New ecosystem validation passes with warning that .env will be created
    const newVal = await manager.validateNewServer({
      root: "demo-service",
      serverPath: "server.js",
      port: "3200",
    });
    assert.equal(newVal.can_create, true);
    assert.equal(newVal.checks.some((c) => c.id === "env" && c.level === "warn"), true);
    assert.equal(newVal.checks.some((c) => c.id === "script_env" && c.level === "pass"), true);

    // Existing ecosystem missing SERVER_PORT and missing .env should fail unless override provided
    fs.writeFileSync(
      path.join(appDir, "ecosystem.config.js"),
      `module.exports = { apps: [{ name: "demo-service", script: "server.js", cwd: ${JSON.stringify(appDir)}, env: { NODE_ENV: "production" } }] };`,
      "utf8"
    );

    const badExisting = await manager.inspectExistingEcosystem({ fileLocation: "demo-service" });
    assert.equal(badExisting.can_create, false);
    assert.equal(badExisting.checks.some((c) => c.id === "ecosystem_port" && c.level === "error"), true);
    assert.equal(badExisting.checks.some((c) => c.id === "env_port" && c.level === "error"), true);

    // Providing a valid override port makes it creatable and plans sync
    const fixedWithOverride = await manager.inspectExistingEcosystem({
      fileLocation: "demo-service",
      overridePort: "3210",
    });
    assert.equal(fixedWithOverride.can_create, true);
    assert.equal(fixedWithOverride.effective_port, "3210");

    // Mismatched ecosystem and .env without override must fail
    fs.writeFileSync(
      path.join(appDir, "ecosystem.config.js"),
      `module.exports = { apps: [{ name: "demo-service", script: "server.js", cwd: ${JSON.stringify(appDir)}, env: { SERVER_PORT: "3200" } }] };`,
      "utf8"
    );
    fs.writeFileSync(path.join(appDir, ".env"), "SERVER_PORT=3999\n", "utf8");

    const mismatch = await manager.inspectExistingEcosystem({ fileLocation: "demo-service" });
    assert.equal(mismatch.can_create, false);
    assert.equal(mismatch.checks.some((c) => c.id === "env_sync" && c.level === "error"), true);

    // Invalid override port must fail, never be silently ignored
    const invalidOverride = await manager.inspectExistingEcosystem({
      fileLocation: "demo-service",
      overridePort: "80",
    });
    assert.equal(invalidOverride.can_create, false);
    assert.equal(invalidOverride.checks.some((c) => c.id === "override" && c.level === "error"), true);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test("hasGitRepo and resolveProcessDir detect git directories and worktree files", () => {
  const base = makeTempDir();
  try {
    const dirWithGitDir = path.join(base, "repo-dir");
    const dirWithGitFile = path.join(base, "worktree-dir");
    const plainDir = path.join(base, "plain-dir");
    fs.mkdirSync(path.join(dirWithGitDir, ".git"), { recursive: true });
    fs.mkdirSync(dirWithGitFile, { recursive: true });
    fs.writeFileSync(path.join(dirWithGitFile, ".git"), "gitdir: ../repo/.git/worktrees/wt\n", "utf8");
    fs.mkdirSync(plainDir, { recursive: true });

    assert.equal(hasGitRepo(dirWithGitDir), true);
    assert.equal(hasGitRepo(dirWithGitFile), true);
    assert.equal(hasGitRepo(plainDir), false);
    assert.equal(hasGitRepo(path.join(base, "missing")), false);
    assert.equal(hasGitRepo(null), false);

    assert.equal(
      resolveProcessDir({ pm2_env: { pm_cwd: dirWithGitDir } }, { envDir: plainDir }),
      dirWithGitDir
    );
    assert.equal(
      resolveProcessDir({ pm2_env: { pm_cwd: "" } }, { envDir: plainDir }),
      plainDir
    );
    assert.equal(resolveProcessDir({ pm2_env: {} }, null), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("gitPullProcess validates process, checks .git, runs git pull, and handles errors/timeouts", async () => {
  const baseDir = makeTempDir();
  try {
    const repoDir = path.join(baseDir, "git-app");
    const plainDir = path.join(baseDir, "plain-app");
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
    fs.mkdirSync(plainDir, { recursive: true });

    const procs = [
      { name: "git-app", pm_id: 1, pm2_env: { pm_cwd: repoDir } },
      { name: "plain-app", pm_id: 2, pm2_env: { pm_cwd: plainDir } },
    ];

    let gitBehavior = "ok";
    const gitCalls = [];

    const manager = createPm2Manager({
      baseDir: baseDir,
      pm2: {
        list: (cb) => cb(null, procs),
        describe: (id, cb) => cb(null, procs.filter((p) => p.pm_id === Number(id))),
      },
      execFile: (cmd, args, opts, cb) => {
        if (cmd === "git") {
          gitCalls.push({ cmd, args, opts });
          if (gitBehavior === "error") {
            const err = new Error("Command failed");
            cb(err, "", "fatal: not a git repository");
            return;
          }
          if (gitBehavior === "timeout") {
            const err = new Error("Timed out");
            err.killed = true;
            err.signal = "SIGTERM";
            cb(err, "", "");
            return;
          }
          cb(null, "Already up to date.\n", "");
          return;
        }
        cb(null, "");
      },
    });

    const badId = await manager.gitPullProcess("abc");
    assert.equal(badId.statusCode, 400);

    const missingProc = await manager.gitPullProcess(99);
    assert.equal(missingProc.statusCode, 404);

    const noGit = await manager.gitPullProcess(2);
    assert.equal(noGit.statusCode, 400);
    assert.equal(gitCalls.length, 0);

    const okRes = await manager.gitPullProcess(1);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.message, "Already up to date.");
    assert.equal(gitCalls.length, 1);
    assert.equal(gitCalls[0].cmd, "git");
    assert.deepEqual(gitCalls[0].args, ["pull"]);
    assert.equal(gitCalls[0].opts.cwd, repoDir);
    assert.equal(gitCalls[0].opts.env.GIT_TERMINAL_PROMPT, "0");

    gitBehavior = "error";
    const errRes = await manager.gitPullProcess(1);
    assert.equal(errRes.statusCode, 500);
    assert.equal(errRes.ok, false);
    assert.match(errRes.error, /not a git repository/);

    gitBehavior = "timeout";
    const timeoutRes = await manager.gitPullProcess(1);
    assert.equal(timeoutRes.statusCode, 500);
    assert.equal(timeoutRes.ok, false);
    assert.match(timeoutRes.error, /timed out/i);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test("restartProcess uses ecosystem.config.js when present, omits updateEnv otherwise, and handles self-restart", async () => {
  const baseDir = makeTempDir();
  try {
    const ecoDir = path.join(baseDir, "eco-app");
    fs.mkdirSync(ecoDir, { recursive: true });
    fs.writeFileSync(path.join(ecoDir, "index.js"), "console.log(process.env.SERVER_PORT);\n", "utf8");
    fs.writeFileSync(
      path.join(ecoDir, "ecosystem.config.js"),
      `module.exports = { apps: [{ name: "eco-alias", script: "index.js", cwd: ".", env: { SERVER_PORT: "3333", NODE_ENV: "production" } }] };`,
      "utf8"
    );

    const procs = [
      {
        name: "eco-proc",
        pm_id: 1,
        pid: 101,
        pm2_env: {
          status: "errored",
          pm_cwd: ecoDir,
          pm_exec_path: path.join(ecoDir, "index.js"),
          env: { SERVER_PORT: "2000" },
        },
      },
      {
        name: "plain-proc",
        pm_id: 2,
        pid: 102,
        pm2_env: {
          status: "online",
          pm_cwd: path.join(baseDir, "plain"),
          pm_exec_path: "/usr/bin/python3",
          env: {},
        },
      },
      {
        name: "Ubuntu-Matrix",
        pm_id: 0,
        pid: 999,
        pm2_env: {
          status: "online",
          pm_cwd: path.join(baseDir, "Ubuntu-Matrix"),
          pm_exec_path: path.join(baseDir, "Ubuntu-Matrix", "server", "server.js"),
          env: { SERVER_PORT: "2000" },
        },
      },
    ];

    const startCalls = [];
    const restartCalls = [];

    const manager = createPm2Manager({
      baseDir: baseDir,
      dashboardPid: 999,
      pm2: {
        describe: (id, cb) => cb(null, procs.filter((p) => p.pm_id === Number(id))),
        start: (appConfig, opts, cb) => {
          startCalls.push({ appConfig, opts });
          cb(null, [appConfig]);
        },
        restart: function (id, opts, cb) {
          if (typeof opts === "function") {
            restartCalls.push({ argCount: 2, id, opts: undefined });
            opts(null, []);
            return;
          }
          restartCalls.push({ argCount: 3, id, opts });
          cb(null, []);
        },
      },
      execFile: (_cmd, _args, _opts, cb) => cb(null, ""),
    });

    assert.equal((await manager.restartProcess("bad")).statusCode, 400);
    assert.equal((await manager.restartProcess(99)).statusCode, 404);

    // Ecosystem process: heals poisoned env and preserves PM2 process name + resolved cwd
    const ecoRes = await manager.restartProcess(1);
    assert.equal(ecoRes.statusCode, 200);
    assert.equal(ecoRes.mode, "ecosystem");
    assert.equal(startCalls.length, 1);
    assert.equal(startCalls[0].appConfig.name, "eco-proc");
    assert.equal(startCalls[0].appConfig.cwd, ecoDir);
    assert.equal(startCalls[0].appConfig.env.SERVER_PORT, "3333");

    // Non-ecosystem process: calls 2-arg pm2.restart without opts/updateEnv
    const plainRes = await manager.restartProcess(2);
    assert.equal(plainRes.statusCode, 200);
    assert.equal(plainRes.mode, "pm2");
    assert.equal(restartCalls.length, 1);
    assert.equal(restartCalls[0].argCount, 2);
    assert.equal(restartCalls[0].id, 2);

    // Self-restart: responds immediately and triggers deferred restart
    const selfRes = await manager.restartProcess(0);
    assert.equal(selfRes.statusCode, 200);
    assert.equal(selfRes.self_restart, true);
    assert.equal(restartCalls.length, 1);

    await new Promise((resolve) => setTimeout(resolve, 320));
    assert.equal(restartCalls.length, 2);
    assert.equal(restartCalls[1].id, 0);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});
