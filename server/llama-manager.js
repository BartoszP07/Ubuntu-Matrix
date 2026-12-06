const fs = require("fs");
const path = require("path");
const { spawn, exec } = require("child_process");

const SYSTEM_PROMPT = {
  role: "system",
  content:
    "You are Matrix Helper, a concise, accurate assistant running locally on an Ubuntu server dashboard (Ubuntu Matrix). When asked about live server state (storage, /mnt/hdd, memory, CPU, PM2, Docker, tunnels, logs, or files), call run_shell_command to check the actual system instead of telling the user to run commands manually.",
};

const HELPER_TOOLS = [
  {
    type: "function",
    function: {
      name: "run_shell_command",
      description:
        "Run a non-interactive shell command on the Ubuntu server to inspect live state (e.g. df -h, free -h, pm2 list, docker ps, tail -n 50). Never run interactive commands like top or tail -f.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "The shell command to execute on the server.",
          },
        },
        required: ["command"],
      },
    },
  },
];

const MAX_TOOL_ROUNDS = 5;
const MAX_TOOL_OUTPUT_CHARS = 6000;

const SHARD_PATTERN = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;
const QUANT_PATTERN = /(?:^|[-_.])((?:I?Q\d+(?:_[A-Z0-9]+)*)|(?:B?F16))(?=[-_.]|\.gguf$)/i;

/**
 * Extracts an optional quantization tag (e.g. Q4_K_M, IQ4_XS, BF16) from a GGUF filename.
 */
function parseQuantization(filename) {
  const match = String(filename || "").match(QUANT_PATTERN);
  return match ? match[1].toUpperCase() : null;
}

/**
 * Extracts a parameter count in billions (e.g. 4, 8, 56, 0.36, 1000) from a model name or filename.
 */
function parseParameterBillions(text) {
  const str = String(text || "");
  if (!str) return null;

  const moeMatch = str.match(/(?:^|[-_./\s])(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*b(?=$|[-_./\s])/i);
  if (moeMatch) {
    const val = Number(moeMatch[1]) * Number(moeMatch[2]);
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  const trillionMatch = str.match(/(?:^|[-_./\s])(\d+(?:\.\d+)?)\s*t(?=$|[-_./\s])/i);
  if (trillionMatch) {
    const val = Number(trillionMatch[1]) * 1000;
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  const billionMatch = str.match(/(?:^|[-_./\s])e?(\d+(?:\.\d+)?)\s*b(?=$|[-_./\s])/i);
  if (billionMatch) {
    const val = Number(billionMatch[1]);
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  const millionMatch = str.match(/(?:^|[-_./\s])(\d+(?:\.\d+)?)\s*m(?=$|[-_./\s])/i);
  if (millionMatch) {
    const val = Number(millionMatch[1]) / 1000;
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  return null;
}

/**
 * Groups .gguf files inside a directory into runnable model entries and an optional mmproj file.
 */
function collectModelsFromFiles(dirPath, files, fsLib, nameBuilder) {
  const ggufFiles = files
    .filter((file) => /\.gguf$/i.test(file))
    .sort((a, b) => a.localeCompare(b));

  const mmprojFile = ggufFiles.find((file) => /mmproj/i.test(file)) || null;
  const mmprojPath = mmprojFile ? path.join(dirPath, mmprojFile) : null;

  const runnableFiles = ggufFiles.filter((file) => !/mmproj/i.test(file));
  const shardGroups = new Map();
  const singleFiles = [];

  for (const file of runnableFiles) {
    const shardMatch = file.match(SHARD_PATTERN);
    if (shardMatch) {
      const prefix = shardMatch[1];
      const partNum = shardMatch[2];
      if (!shardGroups.has(prefix)) {
        shardGroups.set(prefix, { firstFile: null, totalSize: 0 });
      }
      const group = shardGroups.get(prefix);
      try {
        group.totalSize += fsLib.statSync(path.join(dirPath, file)).size;
      } catch (_err) {
        // Ignore unreadable shard sizes
      }
      if (partNum === "00001") {
        group.firstFile = file;
      }
    } else {
      singleFiles.push(file);
    }
  }

  const entries = [];
  for (const file of singleFiles) {
    let size = null;
    try {
      size = fsLib.statSync(path.join(dirPath, file)).size;
    } catch (_err) {
      size = null;
    }
    const stem = file.replace(/\.gguf$/i, "");
    entries.push({
      stem,
      filename: file,
      path: path.join(dirPath, file),
      mmprojPath,
      size,
      quantization_level: parseQuantization(file),
    });
  }

  for (const [prefix, group] of shardGroups.entries()) {
    if (!group.firstFile) continue;
    entries.push({
      stem: prefix,
      filename: group.firstFile,
      path: path.join(dirPath, group.firstFile),
      mmprojPath,
      size: group.totalSize > 0 ? group.totalSize : null,
      quantization_level: parseQuantization(group.firstFile),
    });
  }

  return entries.map((entry, _idx, all) => {
    const name = nameBuilder(entry, all.length);
    return {
      name,
      path: entry.path,
      mmprojPath: entry.mmprojPath,
      size: entry.size,
      quantization_level: entry.quantization_level,
      parameter_billions: parseParameterBillions(name) ?? parseParameterBillions(entry.filename),
    };
  });
}

/**
 * Discovers runnable GGUF models inside vaultDir (one-level subdirectories and top-level files).
 */
function discoverVaultModels(vaultDir, fsLib = fs) {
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
  const topLevelFiles = [];

  for (const entry of dirEntries) {
    if (!entry || !entry.name || entry.name.startsWith(".")) continue;

    const fullEntryPath = path.join(vaultDir, entry.name);
    if (entry.isDirectory()) {
      let subEntries;
      try {
        subEntries = fsLib.readdirSync(fullEntryPath, { withFileTypes: true });
      } catch (_err) {
        continue;
      }
      const subFiles = subEntries
        .filter((sub) => sub && (sub.isFile() || sub.isSymbolicLink()))
        .map((sub) => sub.name);
      const folderModels = collectModelsFromFiles(
        fullEntryPath,
        subFiles,
        fsLib,
        (item, count) => (count === 1 ? entry.name : `${entry.name}/${item.stem}`)
      );
      discovered.push(...folderModels);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      topLevelFiles.push(entry.name);
    }
  }

  if (topLevelFiles.length > 0) {
    discovered.push(
      ...collectModelsFromFiles(vaultDir, topLevelFiles, fsLib, (item) => item.stem)
    );
  }

  discovered.sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, statusCode: 200, models: discovered };
}

/**
 * Manages discovery and on-demand single-process llama-server execution for llm-vault GGUF models.
 */
function createLlamaManager(options = {}) {
  const fsLib = options.fs || fs;
  const spawnFn = options.spawn || spawn;
  const fetchFn = options.fetch || global.fetch;
  const vaultDir = options.vaultDir || process.env.LLM_VAULT_DIR || "/mnt/hdd/llm-archive";
  const llamaBin = options.llamaBin || process.env.LLAMA_SERVER_BIN || "llama-server";
  const port = Number(options.port || process.env.LLAMA_SERVER_PORT) || 8081;
  const contextSize = Number(options.contextSize || process.env.LLAMA_CTX_SIZE) || 16384;
  const threads = options.threads !== undefined ? options.threads : process.env.LLAMA_THREADS || null;
  const startTimeoutMs =
    options.startTimeoutMs !== undefined
      ? Number(options.startTimeoutMs)
      : Number(process.env.LLAMA_START_TIMEOUT_MS) || 180000;
  const idleTimeoutMs =
    options.idleTimeoutMs !== undefined
      ? Number(options.idleTimeoutMs)
      : Number(process.env.LLAMA_IDLE_TIMEOUT_MS) || 300000;
  const healthIntervalMs =
    options.healthIntervalMs !== undefined ? Number(options.healthIntervalMs) : 300;
  const configPath =
    options.configPath || path.join(__dirname, "../data/helper-config.json");
  const envDefaultModel = options.defaultModel || process.env.LLAMA_DEFAULT_MODEL || null;
  const toolTimeoutMs =
    options.toolTimeoutMs !== undefined
      ? Number(options.toolTimeoutMs)
      : Number(process.env.LLAMA_TOOL_TIMEOUT_MS) || 15000;

  function defaultExecCommand(command) {
    return new Promise((resolve) => {
      exec(command, { timeout: toolTimeoutMs, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => {
        const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
        let output = combined;
        if (err) {
          const exitInfo = err.killed
            ? `Command timed out after ${toolTimeoutMs}ms.`
            : `Exit code ${err.code !== undefined ? err.code : 1}: ${err.message}`;
          output = combined ? `${combined}\n[${exitInfo}]` : `[${exitInfo}]`;
        }
        if (!output) {
          output = "(no output)";
        }
        if (output.length > MAX_TOOL_OUTPUT_CHARS) {
          output = output.slice(0, MAX_TOOL_OUTPUT_CHARS) + "\n...[truncated]";
        }
        resolve(output);
      });
    });
  }

  const execCommand = options.execCommand || defaultExecCommand;

  let activeProcess = null;
  let activeModelName = null;
  let activeContextSize = contextSize;
  let idleTimer = null;
  let inFlightCount = 0;
  let switchQueue = Promise.resolve();
  const sessions = new Map();

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function armIdleTimer() {
    clearIdleTimer();
    if (inFlightCount > 0 || !activeProcess || !(idleTimeoutMs > 0)) {
      return;
    }
    idleTimer = setTimeout(() => {
      idleTimer = null;
      stopServer().catch(() => {});
    }, idleTimeoutMs);
    if (typeof idleTimer.unref === "function") {
      idleTimer.unref();
    }
  }

  async function stopServer() {
    clearIdleTimer();
    const proc = activeProcess;
    activeProcess = null;
    activeModelName = null;
    activeContextSize = contextSize;
    if (!proc) {
      return;
    }

    if (proc.exitCode !== null || proc.signalCode !== null) {
      return;
    }

    await new Promise((resolve) => {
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

  function buildSpawnArgs(model) {
    const args = [
      "-m",
      model.path,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "-c",
      String(contextSize),
      "-np",
      "1",
      "--jinja",
    ];
    if (threads) {
      args.push("-t", String(threads));
    }
    if (model.mmprojPath) {
      args.push("--mmproj", model.mmprojPath);
    }
    return args;
  }

  async function ensureModelLoaded(model) {
    if (
      activeProcess &&
      activeModelName === model.name &&
      activeProcess.exitCode === null &&
      activeProcess.signalCode === null
    ) {
      return;
    }

    await stopServer();

    const proc = spawnFn(llamaBin, buildSpawnArgs(model), {
      stdio: ["ignore", "pipe", "pipe"],
    });
    activeProcess = proc;
    activeModelName = model.name;

    let stderrTail = "";
    let spawnErr = null;
    let exitedEarly = false;
    let earlyExitCode = null;

    if (proc.stderr) {
      proc.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-2048);
      });
    }
    if (proc.stdout) {
      proc.stdout.resume();
    }

    proc.once("error", (err) => {
      spawnErr = err;
    });
    proc.once("exit", (code) => {
      exitedEarly = true;
      earlyExitCode = code;
      if (activeProcess === proc) {
        activeProcess = null;
        activeModelName = null;
        activeContextSize = contextSize;
      }
    });

    const deadline = Date.now() + startTimeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, healthIntervalMs));

      if (spawnErr) {
        await stopServer();
        const msg =
          spawnErr.code === "ENOENT"
            ? "Failed to start llama-server (is llama.cpp installed and on PATH?)"
            : `Failed to start llama-server: ${spawnErr.message}`;
        throw new Error(msg);
      }

      if (exitedEarly) {
        await stopServer();
        const detail = stderrTail.trim();
        throw new Error(
          detail
            ? `llama-server exited early (code ${earlyExitCode}): ${detail}`
            : `llama-server exited early (code ${earlyExitCode}).`
        );
      }

      try {
        const res = await fetchFn(`http://127.0.0.1:${port}/health`, { method: "GET" });
        if (res && res.ok) {
          activeContextSize = contextSize;
          try {
            const propsRes = await fetchFn(`http://127.0.0.1:${port}/props`, { method: "GET" });
            if (propsRes && propsRes.ok) {
              const props = await propsRes.json().catch(() => null);
              const nCtx = Number(
                props &&
                  props.default_generation_settings &&
                  props.default_generation_settings.n_ctx
              );
              if (Number.isFinite(nCtx) && nCtx > 0) {
                activeContextSize = nCtx;
              }
            }
          } catch (_propsErr) {
            // Best-effort /props lookup; fall back to configured contextSize
          }
          return;
        }
      } catch (_err) {
        // Server still starting up
      }
    }

    await stopServer();
    throw new Error(`Timed out waiting for llama-server to load ${model.name}.`);
  }

  function readDefaultModel() {
    try {
      const raw = fsLib.readFileSync(configPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.default_model === "string" && parsed.default_model.trim()) {
        return parsed.default_model.trim();
      }
    } catch (_err) {
      // Missing or invalid config file falls back to env default
    }
    return typeof envDefaultModel === "string" && envDefaultModel.trim()
      ? envDefaultModel.trim()
      : null;
  }

  function setDefaultModel(modelName) {
    const cleanModel = typeof modelName === "string" ? modelName.trim() : "";
    if (!cleanModel) {
      return { ok: false, statusCode: 400, error: "Please select an installed model." };
    }
    if (/^gemini(?:[-/]|$)/i.test(cleanModel)) {
      return {
        ok: false,
        statusCode: 400,
        error: "Gemini cloud models are disabled. Select a local vault model.",
      };
    }

    const lookup = findModel(cleanModel);
    if (!lookup.ok) {
      return { ok: false, statusCode: lookup.statusCode, error: lookup.error };
    }

    try {
      fsLib.mkdirSync(path.dirname(configPath), { recursive: true });
      fsLib.writeFileSync(
        configPath,
        JSON.stringify({ default_model: lookup.model.name }, null, 2) + "\n",
        "utf8"
      );
    } catch (err) {
      return {
        ok: false,
        statusCode: 500,
        error: `Failed to save default model: ${err.message}`,
      };
    }

    return { ok: true, statusCode: 200, default_model: lookup.model.name };
  }

  function listModels() {
    const result = discoverVaultModels(vaultDir, fsLib);
    if (!result.ok) {
      return {
        ok: false,
        statusCode: result.statusCode,
        error: result.error,
        models: [],
      };
    }

    const savedDefault = readDefaultModel();
    const defaultModel =
      savedDefault && result.models.some((m) => m.name === savedDefault)
        ? savedDefault
        : null;

    const models = result.models.map((m) => ({
      name: m.name,
      size: m.size,
      quantization_level: m.quantization_level,
      parameter_billions: m.parameter_billions ?? null,
      has_mmproj: Boolean(m.mmprojPath),
      active: m.name === activeModelName,
      is_default: m.name === defaultModel,
    }));

    return {
      ok: true,
      statusCode: 200,
      models,
      active_model: activeModelName,
      default_model: defaultModel,
      context_size: activeContextSize,
    };
  }

  function findModel(name) {
    const result = discoverVaultModels(vaultDir, fsLib);
    if (!result.ok) {
      return { ok: false, statusCode: result.statusCode, error: result.error, model: null };
    }
    const found = result.models.find((m) => m.name === name) || null;
    if (!found) {
      return {
        ok: false,
        statusCode: 404,
        error: `Model not found in llm-vault: ${name}`,
        model: null,
      };
    }
    return { ok: true, statusCode: 200, model: found };
  }

  function getSessionHistory(sessionId) {
    if (!sessions.has(sessionId)) {
      if (sessions.size >= 50) {
        const oldestKey = sessions.keys().next().value;
        sessions.delete(oldestKey);
      }
      sessions.set(sessionId, []);
    }
    return sessions.get(sessionId);
  }

  function normalizeUsage(raw) {
    if (!raw || typeof raw !== "object") {
      return null;
    }
    const promptTokens = Number(raw.prompt_tokens);
    const completionTokens = Number(raw.completion_tokens);
    const totalTokens = Number(raw.total_tokens);
    if (!Number.isFinite(promptTokens) || !Number.isFinite(completionTokens)) {
      return null;
    }
    return {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: Number.isFinite(totalTokens) ? totalTokens : promptTokens + completionTokens,
    };
  }

  function mergeToolCallDelta(toolCallsMap, deltaToolCalls) {
    for (const tc of deltaToolCalls) {
      if (!tc || typeof tc !== "object") continue;
      const idx = Number.isInteger(tc.index) ? tc.index : 0;
      if (!toolCallsMap.has(idx)) {
        toolCallsMap.set(idx, {
          id: "",
          type: "function",
          function: { name: "", arguments: "" },
        });
      }
      const entry = toolCallsMap.get(idx);
      if (typeof tc.id === "string" && tc.id) {
        entry.id = tc.id;
      }
      if (typeof tc.type === "string" && tc.type) {
        entry.type = tc.type;
      }
      if (tc.function && typeof tc.function === "object") {
        if (typeof tc.function.name === "string" && tc.function.name) {
          entry.function.name += tc.function.name;
        }
        if (typeof tc.function.arguments === "string" && tc.function.arguments) {
          entry.function.arguments += tc.function.arguments;
        }
      }
    }
  }

  async function readCompletionResponse(response, isStreaming, emit) {
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const errMsg =
        (data && data.error && (data.error.message || data.error)) ||
        `llama-server returned status ${response.status}`;
      return { ok: false, error: String(errMsg) };
    }

    if (isStreaming && response.body) {
      let content = "";
      let reasoning = "";
      let usage = null;
      const toolCallsMap = new Map();
      const decoder = new TextDecoder();
      let buffer = "";

      const processLine = (rawLine) => {
        const line = rawLine.replace(/\r$/, "").trim();
        if (!line || !line.startsWith("data:")) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") return;

        let parsed;
        try {
          parsed = JSON.parse(payload);
        } catch (_err) {
          return;
        }

        if (parsed && parsed.usage) {
          usage = normalizeUsage(parsed.usage) || usage;
        }
        const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null;
        const delta = choice && choice.delta ? choice.delta : null;
        if (!delta) return;

        if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
          reasoning += delta.reasoning_content;
          if (emit) emit({ type: "reasoning", delta: delta.reasoning_content });
        }
        if (typeof delta.content === "string" && delta.content) {
          content += delta.content;
          if (emit) emit({ type: "token", delta: delta.content });
        }
        if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
          mergeToolCallDelta(toolCallsMap, delta.tool_calls);
        }
      };

      const pushChunk = (chunk) => {
        const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        buffer += text;
        let nlIdx = buffer.indexOf("\n");
        while (nlIdx !== -1) {
          processLine(buffer.slice(0, nlIdx));
          buffer = buffer.slice(nlIdx + 1);
          nlIdx = buffer.indexOf("\n");
        }
      };

      if (typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) pushChunk(value);
        }
      } else {
        for await (const chunk of response.body) {
          if (chunk) pushChunk(chunk);
        }
      }

      const tail = decoder.decode();
      if (tail) buffer += tail;
      if (buffer) processLine(buffer);

      const toolCalls = Array.from(toolCallsMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map((entry) => entry[1]);

      return { ok: true, content, reasoning, toolCalls, usage };
    }

    const data = await response.json().catch(() => ({}));
    const msgObj =
      data &&
      Array.isArray(data.choices) &&
      data.choices[0] &&
      data.choices[0].message
        ? data.choices[0].message
        : {};

    return {
      ok: true,
      content: typeof msgObj.content === "string" ? msgObj.content : "",
      reasoning: typeof msgObj.reasoning_content === "string" ? msgObj.reasoning_content : "",
      toolCalls: Array.isArray(msgObj.tool_calls) ? msgObj.tool_calls : [],
      usage: normalizeUsage(data && data.usage),
    };
  }

  async function sendPrompt({
    prompt,
    modelName,
    sessionId,
    enableThinking = false,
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
      return { ok: false, statusCode: 400, error: "Please select an installed model." };
    }
    if (/^gemini(?:[-/]|$)/i.test(cleanModel)) {
      return {
        ok: false,
        statusCode: 400,
        error: "Gemini cloud models are disabled. Select a local vault model.",
      };
    }

    const lookup = findModel(cleanModel);
    if (!lookup.ok) {
      return { ok: false, statusCode: lookup.statusCode, error: lookup.error };
    }
    const model = lookup.model;

    const rawSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
    const cleanSessionId = /^[A-Za-z0-9_-]{1,64}$/.test(rawSessionId)
      ? rawSessionId
      : "default_matrix_chat";

    clearIdleTimer();
    inFlightCount += 1;

    try {
      const isAlreadyLoaded = Boolean(
        activeProcess &&
          activeModelName === model.name &&
          activeProcess.exitCode === null &&
          activeProcess.signalCode === null
      );
      if (emit) {
        emit({
          type: "status",
          status: isAlreadyLoaded ? "generating" : "loading_model",
          model: model.name,
          context_size: activeContextSize,
        });
      }

      const loadAttempt = switchQueue.then(() => ensureModelLoaded(model));
      switchQueue = loadAttempt.catch(() => {});
      await loadAttempt;

      if (signal && signal.aborted) {
        const abortErr = new Error("Request cancelled.");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      if (emit) {
        emit({
          type: "status",
          status: "generating",
          model: model.name,
          context_size: activeContextSize,
        });
      }

      const history = getSessionHistory(cleanSessionId);
      const workingMessages = [SYSTEM_PROMPT, ...history, { role: "user", content: cleanPrompt }];
      const isStreaming = Boolean(emit);
      let roundContent = "";
      let roundReasoning = "";
      let lastUsage = null;
      let toolsEnabled = true;

      for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
        const allowTools = toolsEnabled && round < MAX_TOOL_ROUNDS;
        const reqBody = {
          model: model.name,
          messages: workingMessages,
          stream: isStreaming,
          chat_template_kwargs: { enable_thinking: Boolean(enableThinking) },
        };
        if (isStreaming) {
          reqBody.stream_options = { include_usage: true };
        }
        if (allowTools) {
          reqBody.tools = HELPER_TOOLS;
          reqBody.tool_choice = "auto";
        }

        const makeFetchOpts = (payload) => {
          const opts = {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          };
          if (signal) {
            opts.signal = signal;
          }
          return opts;
        };

        let response = await fetchFn(
          `http://127.0.0.1:${port}/v1/chat/completions`,
          makeFetchOpts(reqBody)
        );

        // Fall back without tools if the model's template rejects tool schemas
        if (response.status === 400 && allowTools && round === 0) {
          toolsEnabled = false;
          const fallbackBody = {
            model: model.name,
            messages: workingMessages,
            stream: isStreaming,
            chat_template_kwargs: { enable_thinking: Boolean(enableThinking) },
          };
          if (isStreaming) {
            fallbackBody.stream_options = { include_usage: true };
          }
          response = await fetchFn(
            `http://127.0.0.1:${port}/v1/chat/completions`,
            makeFetchOpts(fallbackBody)
          );
        }

        const completion = await readCompletionResponse(response, isStreaming, emit);
        if (!completion.ok) {
          return { ok: false, statusCode: 500, error: completion.error };
        }
        if (completion.usage) {
          lastUsage = completion.usage;
        }

        const toolCalls = completion.toolCalls || [];
        if (allowTools && toolCalls.length > 0) {
          workingMessages.push({
            role: "assistant",
            content: completion.content || "",
            tool_calls: toolCalls,
          });

          for (let idx = 0; idx < toolCalls.length; idx += 1) {
            const call = toolCalls[idx] || {};
            const fn = call.function || {};
            const toolCallId = call.id || `call_${round}_${idx}`;
            const fnName = fn.name || "run_shell_command";

            let toolOutput;
            if (fnName !== "run_shell_command") {
              toolOutput = `Error: Unsupported tool "${fnName}".`;
            } else {
              let parsedArgs = null;
              let argError = null;
              if (fn.arguments && typeof fn.arguments === "object") {
                parsedArgs = fn.arguments;
              } else if (typeof fn.arguments === "string") {
                try {
                  parsedArgs = JSON.parse(fn.arguments);
                } catch (_err) {
                  argError = "Error: Invalid JSON arguments for run_shell_command.";
                }
              } else {
                argError = "Error: Missing arguments for run_shell_command.";
              }

              const cmd =
                parsedArgs && typeof parsedArgs.command === "string"
                  ? parsedArgs.command.trim()
                  : "";
              if (argError) {
                toolOutput = argError;
              } else if (!cmd) {
                toolOutput = "Error: Empty command for run_shell_command.";
              } else {
                if (emit) {
                  emit({ type: "tool", name: fnName, command: cmd });
                }
                try {
                  const resOut = await execCommand(cmd);
                  toolOutput = typeof resOut === "string" && resOut ? resOut : "(no output)";
                } catch (execErr) {
                  toolOutput = `Error running command: ${execErr.message || execErr}`;
                }
              }
            }

            workingMessages.push({
              role: "tool",
              tool_call_id: toolCallId,
              name: fnName,
              content: toolOutput,
            });
          }
          continue;
        }

        roundContent = completion.content || "";
        roundReasoning = completion.reasoning || "";
        break;
      }

      const trimmedContent = roundContent.trim();
      const trimmedReasoning = roundReasoning.trim();
      const finalContent = trimmedContent || trimmedReasoning || "";
      const finalReasoning = trimmedContent ? trimmedReasoning : "";

      history.push({ role: "user", content: cleanPrompt });
      history.push({ role: "assistant", content: finalContent });
      if (history.length > 40) {
        history.splice(0, history.length - 40);
      }

      return {
        ok: true,
        statusCode: 200,
        message: finalContent,
        reasoning: finalReasoning,
        model: model.name,
        usage: lastUsage,
        context_size: activeContextSize,
      };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return { ok: false, statusCode: 499, error: "Request cancelled." };
      }
      console.error("llama-server prompt error:", err);
      return { ok: false, statusCode: 500, error: err.message || "llama-server failed" };
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      armIdleTimer();
    }
  }

  return {
    listModels,
    findModel,
    setDefaultModel,
    sendPrompt,
    stopServer,
  };
}

module.exports = {
  createLlamaManager,
  discoverVaultModels,
  parseParameterBillions,
};
