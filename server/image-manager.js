const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { parseParameterBillions } = require("./llama-manager");

const IMAGE_EXT_PATTERN = /\.(safetensors|ckpt)$/i;
const SAFE_IMAGE_FILENAME = /^[a-zA-Z0-9_-]+\.png$/;
const IGNORED_SUBDIRS = new Set(["modelfiles", "generated-images"]);
const MAX_GALLERY_ITEMS = 50;

function resolveImageParameters(combined, architecture) {
  const explicit = parseParameterBillions(combined);
  if (explicit !== null) {
    return { parameter_billions: explicit, parameter_estimated: false };
  }
  if (/flux/i.test(combined)) {
    return { parameter_billions: 12, parameter_estimated: true };
  }
  if (/sd3(?:\.5)?[-_\s]*large/i.test(combined)) {
    return { parameter_billions: 8, parameter_estimated: true };
  }
  if (/sd3(?:\.5)?[-_\s]*medium/i.test(combined)) {
    return { parameter_billions: 2.5, parameter_estimated: true };
  }
  if (architecture === "SDXL") {
    return { parameter_billions: 2.6, parameter_estimated: true };
  }
  if (architecture === "SD") {
    return { parameter_billions: 0.9, parameter_estimated: true };
  }
  return { parameter_billions: null, parameter_estimated: false };
}

function buildImageModelEntry(name, filePath, filename, fsLib) {
  let size = null;
  try {
    size = fsLib.statSync(filePath).size;
  } catch (_err) {
    size = null;
  }

  const combined = `${name} ${filename}`;
  const format = /\.ckpt$/i.test(filename) ? "CKPT" : "SAFETENSORS";
  const architecture = /xl|sdxl/i.test(combined) ? "SDXL" : "SD";
  const isTurbo = /turbo|lightning/i.test(combined);
  const isSdTurbo = /\bsd[-_]?turbo\b/i.test(combined);
  const isLcm = /(?:^|[-_/\s])lcm(?:[-_/\s]|$)/i.test(combined);
  const paramInfo = resolveImageParameters(combined, architecture);

  return {
    name,
    path: filePath,
    size,
    kind: "image",
    format,
    architecture,
    parameter_billions: paramInfo.parameter_billions,
    parameter_estimated: paramInfo.parameter_estimated,
    default_steps: isTurbo || isLcm ? 4 : 16,
    default_cfg: isSdTurbo ? 1.0 : isLcm ? 1.5 : isTurbo ? 2.0 : 7.0,
    sampling_method: isLcm ? "lcm" : "euler_a",
  };
}

/**
 * Discovers runnable .safetensors / .ckpt image checkpoints inside vaultDir.
 */
function discoverImageModels(vaultDir, fsLib = fs) {
  let rootStat;
  try {
    rootStat = fsLib.statSync(vaultDir);
  } catch (_err) {
    return {
      ok: false,
      statusCode: 503,
      error: `LLM vault directory not found: ${vaultDir}`,
      models: [],
    };
  }

  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      statusCode: 503,
      error: `LLM vault directory not found: ${vaultDir}`,
      models: [],
    };
  }

  let dirEntries;
  try {
    dirEntries = fsLib.readdirSync(vaultDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      statusCode: 503,
      error: `Failed to read LLM vault directory: ${err.message}`,
      models: [],
    };
  }

  const discovered = [];

  for (const entry of dirEntries) {
    if (!entry || !entry.name || entry.name.startsWith(".")) continue;
    if (IGNORED_SUBDIRS.has(entry.name.toLowerCase())) continue;

    const fullEntryPath = path.join(vaultDir, entry.name);
    if (entry.isDirectory()) {
      let subEntries;
      try {
        subEntries = fsLib.readdirSync(fullEntryPath, { withFileTypes: true });
      } catch (_err) {
        continue;
      }

      const imageFiles = subEntries
        .filter(
          (sub) =>
            sub &&
            (sub.isFile() || sub.isSymbolicLink()) &&
            !sub.name.startsWith(".") &&
            IMAGE_EXT_PATTERN.test(sub.name)
        )
        .map((sub) => sub.name)
        .sort((a, b) => a.localeCompare(b));

      for (const file of imageFiles) {
        const stem = file.replace(IMAGE_EXT_PATTERN, "");
        const modelName = imageFiles.length === 1 ? entry.name : `${entry.name}/${stem}`;
        discovered.push(
          buildImageModelEntry(modelName, path.join(fullEntryPath, file), file, fsLib)
        );
      }
    } else if (
      (entry.isFile() || entry.isSymbolicLink()) &&
      IMAGE_EXT_PATTERN.test(entry.name)
    ) {
      const stem = entry.name.replace(IMAGE_EXT_PATTERN, "");
      discovered.push(buildImageModelEntry(stem, fullEntryPath, entry.name, fsLib));
    }
  }

  discovered.sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, statusCode: 200, models: discovered };
}

function normalizeDimension(raw, fallback = 512) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 256 || num > 1024 || num % 64 !== 0) {
    return null;
  }
  return num;
}

function normalizeSteps(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 40) {
    return null;
  }
  return num;
}

function normalizeCfg(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0.5 || num > 15) {
    return null;
  }
  return num;
}

/**
 * Manages discovery, on-demand sd-cli image generation, and gallery persistence.
 */
function createImageManager(options = {}) {
  const fsLib = options.fs || fs;
  const spawnFn = options.spawn || spawn;
  const vaultDir = options.vaultDir || process.env.LLM_VAULT_DIR || "/mnt/hdd/llm-archive";
  const sdCliBin =
    options.sdCliBin || process.env.SD_CLI_BIN || "/home/bpio07/.local/bin/sd-cli";
  const outputDir =
    options.outputDir ||
    process.env.SD_OUTPUT_DIR ||
    path.join(__dirname, "../data/generated-images");
  const weightType =
    options.weightType !== undefined
      ? options.weightType
      : process.env.SD_WEIGHT_TYPE || "q8_0";
  const threads =
    options.threads !== undefined ? options.threads : process.env.SD_THREADS || null;
  const timeoutMs =
    options.timeoutMs !== undefined
      ? Number(options.timeoutMs)
      : Number(process.env.SD_TIMEOUT_MS) || 300000;
  const beforeGenerate =
    typeof options.beforeGenerate === "function" ? options.beforeGenerate : null;

  let activeProc = null;
  let activeModelName = null;
  let isGenerating = false;

  function listModels() {
    const result = discoverImageModels(vaultDir, fsLib);
    if (!result.ok) {
      return {
        ok: false,
        statusCode: result.statusCode,
        error: result.error,
        models: [],
      };
    }

    const models = result.models.map((m) => ({
      name: m.name,
      size: m.size,
      kind: "image",
      format: m.format,
      architecture: m.architecture,
      parameter_billions: m.parameter_billions ?? null,
      parameter_estimated: Boolean(m.parameter_estimated),
      default_steps: m.default_steps,
      default_cfg: m.default_cfg,
      active: m.name === activeModelName,
      is_default: false,
    }));

    return { ok: true, statusCode: 200, models };
  }

  function findModel(name) {
    const result = discoverImageModels(vaultDir, fsLib);
    if (!result.ok) {
      return { ok: false, statusCode: result.statusCode, error: result.error, model: null };
    }
    const found = result.models.find((m) => m.name === name) || null;
    if (!found) {
      return {
        ok: false,
        statusCode: 404,
        error: `Image model not found in llm-vault: ${name}`,
        model: null,
      };
    }
    return { ok: true, statusCode: 200, model: found };
  }

  function buildArgs(model, opts) {
    const args = [
      "-m",
      model.path,
      "-p",
      opts.prompt,
      "-o",
      opts.outputPath,
      "-W",
      String(opts.width),
      "-H",
      String(opts.height),
      "--steps",
      String(opts.steps),
      "--cfg-scale",
      String(opts.cfgScale),
      "--sampling-method",
      model.sampling_method,
      "--vae-tiling",
    ];
    if (weightType) {
      args.push("--type", String(weightType));
    }
    if (opts.negativePrompt) {
      args.push("-n", opts.negativePrompt);
    }
    if (threads) {
      args.push("-t", String(threads));
    }
    return args;
  }

  function killProcess(proc) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch (_err) {
          // Process may have already exited
        }
        done();
      }, 2000);
      if (typeof killTimer.unref === "function") {
        killTimer.unref();
      }
      proc.once("exit", done);
      proc.once("close", done);
      try {
        proc.kill("SIGTERM");
      } catch (_err) {
        done();
      }
    });
  }

  async function stopActive() {
    const proc = activeProc;
    activeProc = null;
    activeModelName = null;
    await killProcess(proc);
  }

  function removeFileQuietly(filePath) {
    try {
      fsLib.unlinkSync(filePath);
    } catch (_err) {
      // Ignore missing or already removed files
    }
  }

  function sidecarPathFor(filename) {
    return path.join(outputDir, `${filename}.json`);
  }

  async function generateImage({
    prompt,
    negativePrompt,
    modelName,
    width,
    height,
    steps,
    cfgScale,
    onEvent = null,
    signal = null,
  }) {
    const emit = typeof onEvent === "function" ? onEvent : null;
    const cleanPrompt = typeof prompt === "string" ? prompt.trim() : "";
    if (!cleanPrompt) {
      return { ok: false, statusCode: 400, error: "Prompt is required." };
    }

    const cleanModel = typeof modelName === "string" ? modelName.trim() : "";
    if (!cleanModel) {
      return { ok: false, statusCode: 400, error: "Please select an image model." };
    }

    const lookup = findModel(cleanModel);
    if (!lookup.ok) {
      return { ok: false, statusCode: lookup.statusCode, error: lookup.error };
    }
    const model = lookup.model;

    const cleanWidth = normalizeDimension(width, 512);
    const cleanHeight = normalizeDimension(height, 512);
    if (cleanWidth === null || cleanHeight === null) {
      return {
        ok: false,
        statusCode: 400,
        error: "Width and height must be multiples of 64 between 256 and 1024.",
      };
    }

    const cleanSteps = normalizeSteps(steps, model.default_steps);
    if (cleanSteps === null) {
      return { ok: false, statusCode: 400, error: "Steps must be an integer between 1 and 40." };
    }

    const cleanCfg = normalizeCfg(cfgScale, model.default_cfg);
    if (cleanCfg === null) {
      return { ok: false, statusCode: 400, error: "CFG scale must be between 0.5 and 15." };
    }

    const cleanNeg = typeof negativePrompt === "string" ? negativePrompt.trim() : "";

    if (isGenerating) {
      return {
        ok: false,
        statusCode: 409,
        error: "Another image is currently generating. Please wait.",
      };
    }

    isGenerating = true;
    activeModelName = model.name;
    const startedAt = Date.now();
    const filename = `img_${startedAt}_${crypto.randomBytes(4).toString("hex")}.png`;
    const outputPath = path.join(outputDir, filename);

    try {
      if (emit) {
        emit({
          type: "status",
          status: "preparing",
          detail: "Freeing memory and loading image model...",
        });
      }

      if (beforeGenerate) {
        await beforeGenerate();
      }

      if (signal && signal.aborted) {
        return { ok: false, statusCode: 499, error: "Image generation cancelled." };
      }

      fsLib.mkdirSync(outputDir, { recursive: true });

      const args = buildArgs(model, {
        prompt: cleanPrompt,
        negativePrompt: cleanNeg,
        outputPath,
        width: cleanWidth,
        height: cleanHeight,
        steps: cleanSteps,
        cfgScale: cleanCfg,
      });

      const runResult = await new Promise((resolve) => {
        const proc = spawnFn(sdCliBin, args, {
          stdio: ["ignore", "pipe", "pipe"],
        });
        activeProc = proc;

        let settled = false;
        let aborted = false;
        let timedOut = false;
        let logTail = "";
        let lineBuffer = "";
        let lastReportedStep = 0;

        const finish = (outcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (signal) {
            signal.removeEventListener("abort", onAbort);
          }
          if (activeProc === proc) {
            activeProc = null;
          }
          resolve(outcome);
        };

        const parseLogChunk = (chunk) => {
          const text = chunk.toString();
          logTail = (logTail + text).slice(-2048);
          lineBuffer += text;

          const parts = lineBuffer.split(/[\r\n]+/);
          lineBuffer = parts.pop() || "";

          for (const line of parts) {
            const cleanLine = line.trim();
            if (!cleanLine || !emit) continue;

            const stepMatch = cleanLine.match(/(\d+)\s*\/\s*(\d+)/);
            if (stepMatch && /step|sampl|it\/s|s\/it|%|\|/i.test(cleanLine)) {
              const step = Number(stepMatch[1]);
              const totalSteps = Number(stepMatch[2]);
              if (
                Number.isFinite(step) &&
                Number.isFinite(totalSteps) &&
                totalSteps > 0 &&
                step > lastReportedStep &&
                step <= totalSteps
              ) {
                lastReportedStep = step;
                emit({
                  type: "status",
                  status: "sampling",
                  step,
                  total_steps: totalSteps,
                  detail: `Generating step ${step}/${totalSteps}...`,
                });
              }
            } else if (/decoding/i.test(cleanLine)) {
              emit({
                type: "status",
                status: "decoding",
                detail: "Decoding image...",
              });
            }
          }
        };

        if (proc.stdout) {
          proc.stdout.on("data", parseLogChunk);
        }
        if (proc.stderr) {
          proc.stderr.on("data", parseLogChunk);
        }

        const onAbort = () => {
          aborted = true;
          killProcess(proc).catch(() => {});
        };
        if (signal) {
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener("abort", onAbort, { once: true });
          }
        }

        const timer =
          timeoutMs > 0
            ? setTimeout(() => {
                timedOut = true;
                killProcess(proc).catch(() => {});
              }, timeoutMs)
            : null;
        if (timer && typeof timer.unref === "function") {
          timer.unref();
        }

        proc.once("error", (err) => {
          const msg =
            err && err.code === "ENOENT"
              ? `Failed to start sd-cli (binary not found at ${sdCliBin})`
              : `Failed to start sd-cli: ${err ? err.message : "unknown error"}`;
          finish({ ok: false, statusCode: 500, error: msg });
        });

        proc.once("exit", (code) => {
          if (aborted) {
            finish({ ok: false, statusCode: 499, error: "Image generation cancelled." });
            return;
          }
          if (timedOut) {
            finish({
              ok: false,
              statusCode: 504,
              error: `Image generation timed out after ${Math.round(timeoutMs / 1000)}s.`,
            });
            return;
          }
          if (code !== 0) {
            const detail = logTail.trim();
            finish({
              ok: false,
              statusCode: 500,
              error: detail
                ? `sd-cli exited with code ${code}: ${detail}`
                : `sd-cli exited with code ${code}.`,
            });
            return;
          }
          finish({ ok: true });
        });
      });

      if (!runResult.ok) {
        removeFileQuietly(outputPath);
        return runResult;
      }

      let stat;
      try {
        stat = fsLib.statSync(outputPath);
      } catch (_err) {
        stat = null;
      }
      if (!stat || stat.size <= 0) {
        removeFileQuietly(outputPath);
        return {
          ok: false,
          statusCode: 500,
          error: "sd-cli finished without producing a valid output image.",
        };
      }

      const durationMs = Date.now() - startedAt;
      const metadata = {
        filename,
        url: `/api/helper/images/${filename}`,
        prompt: cleanPrompt,
        negative_prompt: cleanNeg,
        model: model.name,
        width: cleanWidth,
        height: cleanHeight,
        steps: cleanSteps,
        cfg_scale: cleanCfg,
        duration_ms: durationMs,
        created_at: new Date().toISOString(),
        size: stat.size,
      };

      try {
        fsLib.writeFileSync(
          sidecarPathFor(filename),
          JSON.stringify(metadata, null, 2) + "\n",
          "utf8"
        );
      } catch (_err) {
        // Sidecar metadata write failure should not discard the generated PNG
      }

      return { ok: true, statusCode: 200, image: metadata };
    } catch (err) {
      removeFileQuietly(outputPath);
      return {
        ok: false,
        statusCode: 500,
        error: (err && err.message) || "Image generation failed.",
      };
    } finally {
      activeProc = null;
      activeModelName = null;
      isGenerating = false;
    }
  }

  function listImages() {
    let entries;
    try {
      entries = fsLib.readdirSync(outputDir, { withFileTypes: true });
    } catch (_err) {
      return [];
    }

    const images = [];
    for (const entry of entries) {
      if (!entry || !entry.name || !SAFE_IMAGE_FILENAME.test(entry.name)) continue;
      if (!entry.isFile()) continue;

      const fullPath = path.join(outputDir, entry.name);
      let stat;
      try {
        stat = fsLib.statSync(fullPath);
      } catch (_err) {
        continue;
      }

      let meta = null;
      try {
        const raw = fsLib.readFileSync(sidecarPathFor(entry.name), "utf8");
        meta = JSON.parse(raw);
      } catch (_err) {
        meta = null;
      }

      images.push({
        filename: entry.name,
        url: `/api/helper/images/${entry.name}`,
        prompt: meta && typeof meta.prompt === "string" ? meta.prompt : "",
        negative_prompt:
          meta && typeof meta.negative_prompt === "string" ? meta.negative_prompt : "",
        model: meta && typeof meta.model === "string" ? meta.model : "",
        width: meta && Number.isFinite(Number(meta.width)) ? Number(meta.width) : null,
        height: meta && Number.isFinite(Number(meta.height)) ? Number(meta.height) : null,
        steps: meta && Number.isFinite(Number(meta.steps)) ? Number(meta.steps) : null,
        cfg_scale:
          meta && Number.isFinite(Number(meta.cfg_scale)) ? Number(meta.cfg_scale) : null,
        duration_ms:
          meta && Number.isFinite(Number(meta.duration_ms)) ? Number(meta.duration_ms) : null,
        created_at:
          meta && typeof meta.created_at === "string"
            ? meta.created_at
            : new Date(stat.mtimeMs).toISOString(),
        size: stat.size,
        _mtime: stat.mtimeMs,
      });
    }

    images.sort((a, b) => {
      const timeDiff = Date.parse(b.created_at) - Date.parse(a.created_at);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return b._mtime - a._mtime;
    });

    return images.slice(0, MAX_GALLERY_ITEMS).map(({ _mtime, ...item }) => item);
  }

  function resolveImagePath(filename) {
    const cleanName = typeof filename === "string" ? filename.trim() : "";
    if (!SAFE_IMAGE_FILENAME.test(cleanName)) {
      return { ok: false, statusCode: 400, error: "Invalid image filename." };
    }
    const fullPath = path.join(outputDir, cleanName);
    try {
      const stat = fsLib.statSync(fullPath);
      if (!stat.isFile()) {
        return { ok: false, statusCode: 404, error: "Image not found." };
      }
    } catch (_err) {
      return { ok: false, statusCode: 404, error: "Image not found." };
    }
    return { ok: true, statusCode: 200, fullPath, filename: cleanName };
  }

  function deleteImage(filename) {
    const resolved = resolveImagePath(filename);
    if (!resolved.ok) {
      return resolved;
    }
    try {
      fsLib.unlinkSync(resolved.fullPath);
    } catch (err) {
      return {
        ok: false,
        statusCode: 500,
        error: `Failed to delete image: ${err.message}`,
      };
    }
    removeFileQuietly(sidecarPathFor(resolved.filename));
    return { ok: true, statusCode: 200, deleted: resolved.filename };
  }

  return {
    listModels,
    findModel,
    generateImage,
    listImages,
    resolveImagePath,
    deleteImage,
    stopActive,
  };
}

module.exports = {
  createImageManager,
  discoverImageModels,
};
