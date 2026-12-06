const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Duplex, PassThrough } = require("node:stream");
const express = require("express");

const { createApp } = require("../server/server");
const { discoverImageModels } = require("../server/image-manager");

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
      const buf = Buffer.concat(chunks);
      const rawText = buf.toString("utf8");
      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch (_err) {
        json = null;
      }
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        buffer: buf,
        text: rawText,
        json: async () => json,
      });
      return result;
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });

    process.nextTick(() => {
      if (rawBody) req.push(rawBody);
      req.complete = true;
      req.push(null);
    });
  });
}

test("Image Manager: discovers image checkpoints, generates PNGs via SSE/JSON, and serves gallery CRUD", async (t) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ubuntu-matrix-img-vault-"));
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "ubuntu-matrix-img-out-"));
  t.after(() => {
    fs.rmSync(vaultDir, { recursive: true, force: true });
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  // Text model (ignored by discoverImageModels)
  const qwenDir = path.join(vaultDir, "qwen3.5-9b-uncensored");
  fs.mkdirSync(qwenDir, { recursive: true });
  fs.writeFileSync(path.join(qwenDir, "Qwen3.5-9B.gguf"), "gguf", "utf8");

  // Incomplete download and ignored folders
  const dsDir = path.join(vaultDir, "dreamshaper-xl-v2-turbo");
  fs.mkdirSync(dsDir, { recursive: true });
  fs.writeFileSync(path.join(dsDir, "DreamShaperXL_Turbo_v2_1.safetensors"), "weights", "utf8");
  fs.writeFileSync(path.join(dsDir, "partial.safetensors.part"), "partial", "utf8");
  fs.mkdirSync(path.join(vaultDir, "modelfiles"), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, "modelfiles", "bad.safetensors"), "ignore", "utf8");

  // 1. Direct discovery check
  const disc = discoverImageModels(vaultDir);
  assert.equal(disc.ok, true);
  assert.equal(disc.models.length, 1);
  assert.equal(disc.models[0].name, "dreamshaper-xl-v2-turbo");
  assert.equal(disc.models[0].kind, "image");
  assert.equal(disc.models[0].architecture, "SDXL");
  assert.equal(disc.models[0].parameter_billions, 2.6);
  assert.equal(disc.models[0].parameter_estimated, true);
  assert.equal(disc.models[0].default_steps, 4);
  assert.equal(disc.models[0].default_cfg, 2.0);

  let stopServerCalled = 0;
  const sdSpawnCalls = [];
  let holdNextSpawn = false;
  let releaseHeldSpawn = null;

  const pngStub = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

  const fakeSpawn = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.exitCode = null;
    proc.signalCode = null;
    proc.kill = (sig) => {
      proc.signalCode = sig || "SIGTERM";
      proc.exitCode = 1;
      process.nextTick(() => proc.emit("exit", 1, sig || "SIGTERM"));
      return true;
    };
    sdSpawnCalls.push({ cmd, args, proc });

    const outIdx = args.indexOf("-o");
    const outFile = outIdx !== -1 ? args[outIdx + 1] : null;

    const completeSpawn = () => {
      proc.stderr.write("generating step 1/4\n");
      proc.stderr.write("generating step 4/4\n");
      proc.stderr.write("decoding latents\n");
      if (outFile) {
        fs.writeFileSync(outFile, pngStub);
      }
      proc.exitCode = 0;
      proc.emit("exit", 0, null);
    };

    if (holdNextSpawn) {
      holdNextSpawn = false;
      releaseHeldSpawn = completeSpawn;
    } else {
      setTimeout(completeSpawn, 10);
    }

    return proc;
  };

  const fakeLlamaManager = {
    listModels: () => ({
      ok: true,
      statusCode: 200,
      models: [
        {
          name: "qwen3.5-9b-uncensored",
          size: 4,
          quantization_level: "Q4_K_M",
          has_mmproj: false,
          active: true,
          is_default: true,
        },
      ],
      active_model: "qwen3.5-9b-uncensored",
      default_model: "qwen3.5-9b-uncensored",
      context_size: 16384,
    }),
    stopServer: async () => {
      stopServerCalled += 1;
    },
    setDefaultModel: () => ({ ok: true, statusCode: 200, default_model: "qwen3.5-9b-uncensored" }),
    sendPrompt: async () => ({ ok: true, statusCode: 200, message: "ok", model: "qwen3.5-9b-uncensored" }),
  };

  const app = createApp({
    pm2: { list: (cb) => cb(null, []), disconnect: () => {} },
    enableSysinfo: false,
    minecraftRouter: express.Router(),
    llamaManager: fakeLlamaManager,
    llamaVaultDir: vaultDir,
    sdCliBin: "/home/bpio07/.local/bin/sd-cli",
    imageOutputDir: outputDir,
    sdWeightType: "q8_0",
    spawn: fakeSpawn,
  });

  // 2. /api/helper/models returns both text and image models
  const modelsRes = await invokeApp(app, "GET", "/api/helper/models");
  assert.equal(modelsRes.status, 200);
  const modelsJson = await modelsRes.json();
  assert.deepEqual(
    modelsJson.models.map((m) => ({ name: m.name, kind: m.kind })),
    [
      { name: "dreamshaper-xl-v2-turbo", kind: "image" },
      { name: "qwen3.5-9b-uncensored", kind: "text" },
    ]
  );

  // 3. Rejects invalid inputs
  for (const [badBody, expected] of [
    [{ prompt: "", model: "dreamshaper-xl-v2-turbo" }, 400],
    [{ prompt: "sunset", model: "missing-model" }, 404],
    [{ prompt: "sunset", model: "dreamshaper-xl-v2-turbo", width: 500, height: 512 }, 400],
    [{ prompt: "sunset", model: "dreamshaper-xl-v2-turbo", steps: 99 }, 400],
  ]) {
    const badRes = await invokeApp(app, "POST", "/api/helper/generate-image", badBody);
    assert.equal(badRes.status, expected);
  }

  // 4. Streaming SSE image generation stops llama-server, runs sd-cli, and emits status + done
  const sseRes = await invokeApp(app, "POST", "/api/helper/generate-image", {
    prompt: "A neon cyber server rack",
    model: "dreamshaper-xl-v2-turbo",
    width: 512,
    height: 512,
    stream: true,
  });
  assert.equal(sseRes.status, 200);
  assert.equal(stopServerCalled, 1);
  assert.equal(sdSpawnCalls.length, 1);
  assert.equal(sdSpawnCalls[0].cmd, "/home/bpio07/.local/bin/sd-cli");
  assert.ok(sdSpawnCalls[0].args.includes("--vae-tiling"));
  assert.ok(sdSpawnCalls[0].args.includes("--type"));

  const events = sseRes.text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5).trim()));
  assert.ok(events.some((e) => e.type === "status" && e.status === "preparing"));
  assert.ok(events.some((e) => e.type === "status" && e.status === "sampling" && e.step === 1));
  assert.ok(events.some((e) => e.type === "status" && e.status === "decoding"));
  const doneEvt = events.find((e) => e.type === "done");
  assert.ok(doneEvt && doneEvt.image);
  assert.match(doneEvt.image.filename, /^img_\d+_[a-f0-9]+\.png$/);
  assert.equal(doneEvt.image.width, 512);
  assert.equal(doneEvt.image.steps, 4);

  // 5. Concurrent request is rejected with 409
  holdNextSpawn = true;
  const firstGenPromise = invokeApp(app, "POST", "/api/helper/generate-image", {
    prompt: "First job",
    model: "dreamshaper-xl-v2-turbo",
  });
  await new Promise((r) => setTimeout(r, 15));
  const conflictRes = await invokeApp(app, "POST", "/api/helper/generate-image", {
    prompt: "Second concurrent job",
    model: "dreamshaper-xl-v2-turbo",
  });
  assert.equal(conflictRes.status, 409);
  releaseHeldSpawn();
  const firstGenRes = await firstGenPromise;
  assert.equal(firstGenRes.status, 200);

  // 6. Gallery list, file serve, path traversal guard, and delete
  const listRes = await invokeApp(app, "GET", "/api/helper/images");
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.images.length, 2);

  const targetFile = doneEvt.image.filename;
  const badGet = await invokeApp(app, "GET", "/api/helper/images/..%2Fsecret.png");
  assert.equal(badGet.status, 400);

  const fileRes = await invokeApp(app, "GET", `/api/helper/images/${targetFile}`);
  assert.equal(fileRes.status, 200);
  assert.deepEqual(fileRes.buffer, pngStub);

  const delRes = await invokeApp(app, "DELETE", `/api/helper/images/${targetFile}`);
  assert.equal(delRes.status, 200);
  assert.equal(fs.existsSync(path.join(outputDir, targetFile)), false);
  assert.equal(fs.existsSync(path.join(outputDir, `${targetFile}.json`)), false);

  // 7. LCM SD 1.5 checkpoint defaults to 4 steps, CFG 1.5, and --sampling-method lcm
  const lcmDir = path.join(vaultDir, "lcm-dreamshaper-v7-sd15");
  fs.mkdirSync(lcmDir, { recursive: true });
  fs.writeFileSync(path.join(lcmDir, "LCM_Dreamshaper_v7_4k.safetensors"), "weights", "utf8");
  const lcmMeta = discoverImageModels(vaultDir).models.find(
    (m) => m.name === "lcm-dreamshaper-v7-sd15"
  );
  assert.ok(lcmMeta);
  assert.equal(lcmMeta.architecture, "SD");
  assert.equal(lcmMeta.parameter_billions, 0.9);
  assert.equal(lcmMeta.parameter_estimated, true);
  assert.equal(lcmMeta.default_steps, 4);
  assert.equal(lcmMeta.default_cfg, 1.5);
  assert.equal(lcmMeta.sampling_method, "lcm");

  const lcmGenRes = await invokeApp(app, "POST", "/api/helper/generate-image", {
    prompt: "LCM fast render",
    model: "lcm-dreamshaper-v7-sd15",
  });
  assert.equal(lcmGenRes.status, 200);
  const lcmArgs = sdSpawnCalls[sdSpawnCalls.length - 1].args;
  assert.equal(lcmArgs[lcmArgs.indexOf("--sampling-method") + 1], "lcm");
  assert.equal(lcmArgs[lcmArgs.indexOf("--steps") + 1], "4");
  assert.equal(lcmArgs[lcmArgs.indexOf("--cfg-scale") + 1], "1.5");

  // 8. sd-turbo checkpoint defaults to 4 steps and CFG 1.0
  const sdTurboDir = path.join(vaultDir, "sd-turbo");
  fs.mkdirSync(sdTurboDir, { recursive: true });
  fs.writeFileSync(path.join(sdTurboDir, "sd_turbo.safetensors"), "weights", "utf8");
  const sdTurboMeta = discoverImageModels(vaultDir).models.find(
    (m) => m.name === "sd-turbo"
  );
  assert.ok(sdTurboMeta);
  assert.equal(sdTurboMeta.architecture, "SD");
  assert.equal(sdTurboMeta.parameter_billions, 0.9);
  assert.equal(sdTurboMeta.parameter_estimated, true);
  assert.equal(sdTurboMeta.default_steps, 4);
  assert.equal(sdTurboMeta.default_cfg, 1.0);
  assert.equal(sdTurboMeta.sampling_method, "euler_a");
});
