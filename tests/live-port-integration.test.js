const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");

const { createPm2Manager } = require("../server/pm2-manager");

test("collectLivePortMap detects a real isolated child HTTP server socket without touching PM2", async () => {
  const childCode = [
    'const http = require("node:http");',
    'const srv = http.createServer((req, res) => res.end("ok"));',
    'srv.listen(0, "127.0.0.1", () => {',
    "  process.stdout.write(JSON.stringify({ port: srv.address().port }) + '\\n');",
    "});",
    'process.on("SIGTERM", () => srv.close(() => process.exit(0)));',
  ].join("\n");

  const child = spawn(process.execPath, ["-e", childCode], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    const boundPort = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("Timed out waiting for test server port")), 4000);
      child.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const line = buf.split("\n")[0].trim();
        if (line) {
          clearTimeout(timer);
          resolve(JSON.parse(line).port);
        }
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const manager = createPm2Manager({
      pm2: {
        list: (cb) => cb(null, []),
        describe: (id, cb) => cb(null, []),
      },
    });

    const liveMap = await manager.collectLivePortMap();
    const detectedPorts = liveMap.pidToPorts.get(child.pid) || [];
    assert.equal(detectedPorts.includes(boundPort), true);
    assert.equal(liveMap.allListeningPorts.has(boundPort), true);
  } finally {
    if (!child.killed) {
      child.kill();
    }
  }
});

test("client ValidatePort rejects decimals, out-of-range ports, empty strings, and used ports", () => {
  const scriptSrc = fs.readFileSync(
    path.join(__dirname, "..", "client", "scripts", "script.js"),
    "utf8"
  );

  const match = scriptSrc.match(/function ValidatePort\(port,\s*used_ports\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, "ValidatePort function should exist in client/scripts/script.js");

  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(match[0], sandbox);

  const ValidatePort = sandbox.ValidatePort;
  assert.equal(ValidatePort("3000", []), true);
  assert.equal(ValidatePort(" 3004 ", [3001]), true);
  assert.equal(ValidatePort("3000.5", []), false);
  assert.equal(ValidatePort("1000", []), false);
  assert.equal(ValidatePort("65536", []), false);
  assert.equal(ValidatePort("", []), false);
  assert.equal(ValidatePort("3004", [3004]), false);
  assert.equal(ValidatePort("abc", []), false);
});
