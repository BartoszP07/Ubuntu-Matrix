// Helper AI Model Selector
const modelSelector = document.getElementById("model-selector");
const modelSelectorBtn = document.getElementById("model-selector-btn");
const selectedModelLabel = document.getElementById("selected-model-label");
const modelPickerOverlay = document.getElementById("model-picker-overlay");
const closeModelOverlayBtn = document.getElementById("close-model-overlay-button");
const modelOverlayBackdrop = document.getElementById("overlay-shadow");
const modelOptionsList = document.getElementById("model-options-list");
const refreshModelsBtn = document.getElementById("refresh-models-btn");
const selectDefaultModelBtn = document.getElementById("select-default-model-btn");
const defaultModelFooterLabel = document.getElementById("default-model-footer-label");

const MODEL_STORAGE_KEY = "matrix_helper_model";
const THINKING_STORAGE_KEY = "matrix_helper_thinking";
let currentAiModel = "";
let activeLoadedModel = "";
let defaultAiModel = "";
let loadedModels = [];
let activeContextSize = 16384;
let currentTokenUsage = null;
let isThinkingEnabled = false;
let activeRequestController = null;
let isLoadingModels = false;
let isSavingDefault = false;
let isSendingPrompt = false;

function OpenModelOverlay() {
    if (!modelPickerOverlay) return;
    if (modelOverlayBackdrop && !modelOverlayBackdrop.classList.contains("appear")) {
        modelOverlayBackdrop.classList.add("appear");
    }
    if (!modelPickerOverlay.classList.contains("appear")) {
        modelPickerOverlay.classList.add("appear");
    }
    if (modelSelector) {
        modelSelector.classList.add("open");
    }
    if (modelSelectorBtn) {
        modelSelectorBtn.setAttribute("aria-expanded", "true");
    }
    if (typeof ToggleAreaScroll === "function") {
        ToggleAreaScroll(true);
    }

    const focusTarget =
        (modelOptionsList && modelOptionsList.querySelector(".model-option-row.active .model-option")) ||
        (modelOptionsList && modelOptionsList.querySelector(".model-option")) ||
        closeModelOverlayBtn;
    if (focusTarget && typeof focusTarget.focus === "function") {
        focusTarget.focus();
    }
}

function CloseModelOverlay() {
    const hadFocusInside =
        modelPickerOverlay &&
        document.activeElement &&
        modelPickerOverlay.contains(document.activeElement);

    if (modelOverlayBackdrop) {
        modelOverlayBackdrop.classList.remove("appear");
    }
    if (modelPickerOverlay) {
        modelPickerOverlay.classList.remove("appear");
    }
    if (modelSelector) {
        modelSelector.classList.remove("open");
    }
    if (modelSelectorBtn) {
        modelSelectorBtn.setAttribute("aria-expanded", "false");
    }
    if (typeof ToggleAreaScroll === "function") {
        ToggleAreaScroll(false);
    }
    if (hadFocusInside && modelSelectorBtn && typeof modelSelectorBtn.focus === "function") {
        modelSelectorBtn.focus();
    }
}

function updateSendButtonState() {
    if (send_prompt_button) {
        send_prompt_button.disabled = isSendingPrompt || !currentAiModel;
    }
}

function formatModelSize(bytes) {
    if (typeof bytes !== "number" || bytes <= 0) return "";
    const gb = bytes / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(1)} GB`;
    const mb = bytes / (1024 * 1024);
    return `${Math.round(mb)} MB`;
}

function parseClientParameterBillions(text) {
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

function getModelParameterInfo(model) {
    if (!model) return { billions: null, estimated: false };

    if (typeof model.parameter_billions === "number" && Number.isFinite(model.parameter_billions) && model.parameter_billions > 0) {
        return {
            billions: model.parameter_billions,
            estimated: Boolean(model.parameter_estimated),
        };
    }

    const parsed = parseClientParameterBillions(model.name);
    if (parsed !== null) {
        return { billions: parsed, estimated: false };
    }

    if (model.kind === "image") {
        const name = String(model.name || "");
        if (/flux/i.test(name)) return { billions: 12, estimated: true };
        if (/sd3(?:\.5)?[-_\s]*large/i.test(name)) return { billions: 8, estimated: true };
        if (/sd3(?:\.5)?[-_\s]*medium/i.test(name)) return { billions: 2.5, estimated: true };
        if (model.architecture === "SDXL" || /xl|sdxl/i.test(name)) return { billions: 2.6, estimated: true };
        if (model.architecture === "SD") return { billions: 0.9, estimated: true };
    }

    return { billions: null, estimated: false };
}

function formatParameterBadge(model) {
    const info = getModelParameterInfo(model);
    if (info.billions === null) return "";

    const prefix = info.estimated ? "~" : "";
    if (info.billions >= 1000) {
        const t = (info.billions / 1000).toFixed(1).replace(/\.0$/, "");
        return `${prefix}${t}T`;
    }
    if (info.billions >= 1) {
        const b = info.billions.toFixed(1).replace(/\.0$/, "");
        return `${prefix}${b}B`;
    }
    return `${prefix}${Math.round(info.billions * 1000)}M`;
}

function compareModelsByParameters(a, b) {
    const paramA = getModelParameterInfo(a).billions;
    const paramB = getModelParameterInfo(b).billions;

    if (paramA !== null && paramB !== null && paramA !== paramB) {
        return paramA - paramB;
    }
    if (paramA !== null && paramB === null) return -1;
    if (paramA === null && paramB !== null) return 1;

    const sizeA = typeof a.size === "number" && a.size > 0 ? a.size : null;
    const sizeB = typeof b.size === "number" && b.size > 0 ? b.size : null;
    if (sizeA !== null && sizeB !== null && sizeA !== sizeB) {
        return sizeA - sizeB;
    }
    if (sizeA !== null && sizeB === null) return -1;
    if (sizeA === null && sizeB !== null) return 1;

    return String(a.name || "").localeCompare(String(b.name || ""));
}

function groupAndSortModels(models) {
    const text = [];
    const image = [];
    (Array.isArray(models) ? models : []).forEach(function (model) {
        if (model && model.kind === "image") {
            image.push(model);
        } else if (model) {
            text.push(model);
        }
    });
    text.sort(compareModelsByParameters);
    image.sort(compareModelsByParameters);
    return { text, image };
}

function buildModelTag(model) {
    const parts = [];
    if (model.kind === "image") {
        if (model.architecture) parts.push(model.architecture);
        const sizeText = formatModelSize(model.size);
        if (sizeText) parts.push(sizeText);
        if (model.active) parts.push("Generating");
        return parts.length > 0 ? parts.join(" • ") : "Image checkpoint";
    }
    if (model.quantization_level) parts.push(model.quantization_level);
    const sizeText = formatModelSize(model.size);
    if (sizeText) parts.push(sizeText);
    if (model.name === defaultAiModel) parts.push("Default");
    if (model.active) parts.push("Loaded");
    return parts.length > 0 ? parts.join(" • ") : "Local • GGUF";
}

function getModelMeta(modelName) {
    return loadedModels.find(function (m) {
        return m.name === modelName;
    }) || null;
}

function isImageModelSelected() {
    const meta = getModelMeta(currentAiModel);
    return Boolean(meta && meta.kind === "image");
}

function updateDefaultFooterButton(errorText) {
    if (!selectDefaultModelBtn || !defaultModelFooterLabel) return;

    if (errorText) {
        selectDefaultModelBtn.disabled = false;
        selectDefaultModelBtn.classList.remove("is-default-active");
        defaultModelFooterLabel.textContent = errorText;
        return;
    }

    if (!currentAiModel || loadedModels.length === 0) {
        selectDefaultModelBtn.disabled = true;
        selectDefaultModelBtn.classList.remove("is-default-active");
        defaultModelFooterLabel.textContent = "No default set";
        return;
    }

    if (isSavingDefault) {
        selectDefaultModelBtn.disabled = true;
        defaultModelFooterLabel.textContent = "Saving default...";
        return;
    }

    if (!defaultAiModel) {
        if (isImageModelSelected()) {
            selectDefaultModelBtn.disabled = true;
            selectDefaultModelBtn.classList.remove("is-default-active");
            defaultModelFooterLabel.textContent = "Default applies to text models";
            return;
        }
        selectDefaultModelBtn.disabled = false;
        selectDefaultModelBtn.classList.remove("is-default-active");
        defaultModelFooterLabel.textContent = "Set as default";
        return;
    }

    selectDefaultModelBtn.classList.add("is-default-active");
    if (defaultAiModel === currentAiModel) {
        selectDefaultModelBtn.disabled = true;
        defaultModelFooterLabel.textContent = `Default: ${defaultAiModel}`;
    } else {
        selectDefaultModelBtn.disabled = false;
        defaultModelFooterLabel.textContent = `Use default: ${defaultAiModel}`;
    }
}

function createStarSvg() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "model-star-icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
    polygon.setAttribute("points", "12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2");
    svg.appendChild(polygon);
    return svg;
}

function createModelOptionRow(model) {
    const row = document.createElement("div");
    row.className = "model-option-row";
    row.setAttribute("data-model", model.name);
    if (model.name === currentAiModel) {
        row.classList.add("active");
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "model-option";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(model.name === currentAiModel));
    btn.setAttribute("data-model", model.name);

    const infoSpan = document.createElement("span");
    infoSpan.className = "model-option-info";

    const nameRow = document.createElement("span");
    nameRow.className = "model-option-name-row";

    const nameSpan = document.createElement("span");
    nameSpan.className = "model-option-name";
    nameSpan.textContent = model.name;
    nameRow.appendChild(nameSpan);

    const paramText = formatParameterBadge(model);
    if (paramText) {
        const paramBadge = document.createElement("span");
        paramBadge.className = "model-param-badge";
        paramBadge.textContent = paramText;
        nameRow.appendChild(paramBadge);
    }

    const tagSpan = document.createElement("span");
    tagSpan.className = "model-option-tag";
    tagSpan.textContent = buildModelTag(model);

    const checkSpan = document.createElement("span");
    checkSpan.className = "model-option-check";
    checkSpan.textContent = "✓";

    infoSpan.appendChild(nameRow);
    infoSpan.appendChild(tagSpan);
    btn.appendChild(infoSpan);
    btn.appendChild(checkSpan);

    btn.addEventListener("click", function (e) {
        e.stopPropagation();
        selectModel(model.name);
        CloseModelOverlay();
    });

    const isImage = model.kind === "image";
    const isDefault = !isImage && model.name === defaultAiModel;
    row.appendChild(btn);

    if (!isImage) {
        const starBtn = document.createElement("button");
        starBtn.type = "button";
        starBtn.className = isDefault ? "model-star-btn is-default" : "model-star-btn";
        starBtn.disabled = isSavingDefault;
        starBtn.setAttribute("aria-pressed", String(isDefault));
        starBtn.setAttribute(
            "aria-label",
            isDefault ? `Default model: ${model.name}` : `Set ${model.name} as default model`
        );
        starBtn.title = isDefault ? `Default model: ${model.name}` : `Set ${model.name} as default`;
        starBtn.appendChild(createStarSvg());

        starBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            setDefaultModel(model.name);
        });

        row.appendChild(starBtn);
    }

    return row;
}

function renderModelCategorySection(title, models, emptyMessage) {
    const section = document.createElement("section");
    section.className = "model-category-section";
    section.setAttribute("role", "group");
    section.setAttribute("aria-label", title);

    const header = document.createElement("div");
    header.className = "model-category-header";

    const titleEl = document.createElement("h4");
    titleEl.className = "model-category-title";
    titleEl.textContent = title;

    const countEl = document.createElement("span");
    countEl.className = "model-category-count";
    countEl.textContent = String(models.length);

    header.appendChild(titleEl);
    header.appendChild(countEl);
    section.appendChild(header);

    if (models.length === 0) {
        const emptyEl = document.createElement("p");
        emptyEl.className = "model-category-empty";
        emptyEl.textContent = emptyMessage;
        section.appendChild(emptyEl);
        return section;
    }

    const list = document.createElement("div");
    list.className = "model-category-list";
    models.forEach(function (model) {
        list.appendChild(createModelOptionRow(model));
    });
    section.appendChild(list);
    return section;
}

function renderModelOptions() {
    if (!modelOptionsList) return;
    modelOptionsList.innerHTML = "";

    const grouped = groupAndSortModels(loadedModels);
    modelOptionsList.appendChild(
        renderModelCategorySection("Text Models", grouped.text, "No text models installed in llm-vault.")
    );
    modelOptionsList.appendChild(
        renderModelCategorySection("Image Models", grouped.image, "No image models installed in llm-vault.")
    );
}

async function setDefaultModel(modelName) {
    if (!modelName || isSavingDefault || modelName === defaultAiModel) return;

    isSavingDefault = true;
    renderModelOptions();
    updateDefaultFooterButton();

    let saveError = "";
    try {
        const response = await fetch("/api/helper/default-model", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: modelName }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.default_model) {
            saveError = data.error || "Failed to save default";
            console.error("Failed to save default model:", saveError);
        } else {
            defaultAiModel = data.default_model;
        }
    } catch (err) {
        saveError = "Failed to save default";
        console.error(err);
    } finally {
        isSavingDefault = false;
        renderModelOptions();
        updateDefaultFooterButton(saveError);
    }
}

function selectModel(modelName) {
    currentAiModel = modelName;
    if (modelSelector) {
        modelSelector.setAttribute("data-selected-model", modelName);
        modelSelector.classList.remove("unavailable");
    }
    if (selectedModelLabel) {
        selectedModelLabel.textContent = modelName;
    }
    try {
        localStorage.setItem(MODEL_STORAGE_KEY, modelName);
    } catch (_err) {
        // Ignore storage errors in restricted contexts
    }
    if (modelOptionsList) {
        modelOptionsList.querySelectorAll(".model-option-row").forEach(function (row) {
            const isActive = row.getAttribute("data-model") === modelName;
            row.classList.toggle("active", isActive);
            const opt = row.querySelector(".model-option");
            if (opt) {
                opt.setAttribute("aria-selected", String(isActive));
            }
        });
    }
    updateDefaultFooterButton();
    syncComposerForModel();
    updateSendButtonState();
}

function renderModelEmptyState(message, labelText) {
    currentAiModel = "";
    defaultAiModel = "";
    loadedModels = [];
    if (modelSelector) {
        modelSelector.setAttribute("data-selected-model", "");
        modelSelector.classList.add("unavailable");
    }
    if (selectedModelLabel) {
        selectedModelLabel.textContent = labelText;
    }
    if (modelOptionsList) {
        modelOptionsList.innerHTML = "";
        const emptyEl = document.createElement("p");
        emptyEl.className = "model-empty-state";
        emptyEl.textContent = message;
        modelOptionsList.appendChild(emptyEl);
    }
    updateDefaultFooterButton();
    syncComposerForModel();
    updateSendButtonState();
}

async function LoadHelperModels() {
    if (isLoadingModels) return;
    isLoadingModels = true;

    if (refreshModelsBtn) {
        refreshModelsBtn.disabled = true;
    }
    if (!currentAiModel && selectedModelLabel) {
        selectedModelLabel.textContent = "Loading models...";
    }

    try {
        const response = await fetch("/api/helper/models");
        const data = await response.json();

        if (!response.ok) {
            activeLoadedModel = "";
            renderModelEmptyState(data.error || "Could not load vault models.", "Vault unavailable");
            return;
        }

        activeLoadedModel = typeof data.active_model === "string" ? data.active_model : "";
        defaultAiModel = typeof data.default_model === "string" ? data.default_model : "";
        if (typeof data.context_size === "number" && data.context_size > 0) {
            activeContextSize = data.context_size;
        }
        updateTokenUsageDisplay();
        const models = Array.isArray(data.models) ? data.models : [];
        if (models.length === 0) {
            renderModelEmptyState("No .gguf models found in llm-vault.", "No models found");
            return;
        }

        loadedModels = models;

        let savedModel = "";
        try {
            savedModel = localStorage.getItem(MODEL_STORAGE_KEY) || "";
        } catch (_err) {
            savedModel = "";
        }

        const availableNames = models.map(function (m) {
            return m.name;
        });
        const grouped = groupAndSortModels(models);
        const fallbackModel = grouped.text[0] || grouped.image[0];
        let chosen = fallbackModel ? fallbackModel.name : availableNames[0];
        if (currentAiModel && availableNames.includes(currentAiModel)) {
            chosen = currentAiModel;
        } else if (defaultAiModel && availableNames.includes(defaultAiModel)) {
            chosen = defaultAiModel;
        } else if (savedModel && availableNames.includes(savedModel)) {
            chosen = savedModel;
        }

        currentAiModel = chosen;
        renderModelOptions();
        selectModel(chosen);
    } catch (err) {
        console.error(err);
        activeLoadedModel = "";
        renderModelEmptyState("Could not load vault models.", "Vault unavailable");
    } finally {
        isLoadingModels = false;
        if (refreshModelsBtn) {
            refreshModelsBtn.disabled = false;
        }
        updateSendButtonState();
    }
}

if (modelSelector && modelSelectorBtn) {
    modelSelectorBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        if (modelPickerOverlay && modelPickerOverlay.classList.contains("appear")) {
            CloseModelOverlay();
        } else {
            OpenModelOverlay();
        }
    });

    if (closeModelOverlayBtn) {
        closeModelOverlayBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            CloseModelOverlay();
        });
    }

    if (refreshModelsBtn) {
        refreshModelsBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            LoadHelperModels();
        });
    }

    if (selectDefaultModelBtn) {
        selectDefaultModelBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            if (!defaultAiModel) {
                setDefaultModel(currentAiModel);
            } else if (defaultAiModel !== currentAiModel) {
                selectModel(defaultAiModel);
                CloseModelOverlay();
            }
        });
    }
}

// Chat Formatting & Server Communication
const send_prompt_button = document.getElementById("send-prompt-btn");
const clear_chat_button = document.getElementById("clear-chat-btn");
const prompt_input = document.getElementById("prompt-input");
const helper_holder_div = document.getElementById("helper-holder-div");
const helper_chat_area = document.getElementById("helper-chat-area");
const tokenUsageText = document.getElementById("token-usage-text");
const tokenUsageBarFill = document.getElementById("token-usage-bar-fill");
const tokenUsageDetail = document.getElementById("token-usage-detail");
const tokenUsageBar = document.querySelector(".token-usage-bar");
const thinkingToggleBtn = document.getElementById("thinking-toggle-btn");
const thinkingToggleLabel = document.getElementById("thinking-toggle-label");
const imageSizeSelect = document.getElementById("image-size-select");
const toggleGalleryBtn = document.getElementById("toggle-gallery-btn");
const galleryCountBadge = document.getElementById("gallery-count-badge");
const helperGalleryPanel = document.getElementById("helper-gallery-panel");
const closeGalleryBtn = document.getElementById("close-gallery-btn");
const helperGalleryGrid = document.getElementById("helper-gallery-grid");
const imageLightbox = document.getElementById("image-lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const lightboxCaption = document.getElementById("lightbox-caption");
const lightboxDownloadBtn = document.getElementById("lightbox-download-btn");
const lightboxCloseBtn = document.getElementById("lightbox-close-btn");

let galleryImages = [];

// Unique chat session ID per page load (or reset when clearing chat)
let chat_session_id = "matrix_" + Date.now();

function updateTokenUsageDisplay() {
    if (!tokenUsageText || !tokenUsageBarFill || !tokenUsageDetail) return;

    if (isImageModelSelected()) {
        const sizeVal = imageSizeSelect ? imageSizeSelect.value : "512x512";
        tokenUsageText.textContent = `Image Mode • ${sizeVal}`;
        tokenUsageBarFill.style.width = "0%";
        tokenUsageBarFill.classList.remove("is-warn", "is-high");
        if (tokenUsageBar) {
            tokenUsageBar.setAttribute("aria-valuenow", "0");
        }
        tokenUsageDetail.textContent = "Local sd-cli CPU generation";
        return;
    }

    const ctxLabel = activeContextSize > 0 ? activeContextSize.toLocaleString() : "--";
    if (!currentTokenUsage) {
        tokenUsageText.textContent = `0 / ${ctxLabel} tokens`;
        tokenUsageBarFill.style.width = "0%";
        tokenUsageBarFill.classList.remove("is-warn", "is-high");
        if (tokenUsageBar) {
            tokenUsageBar.setAttribute("aria-valuenow", "0");
        }
        tokenUsageDetail.textContent = "No messages yet";
        return;
    }

    const promptTokens = Number(currentTokenUsage.prompt_tokens) || 0;
    const completionTokens = Number(currentTokenUsage.completion_tokens) || 0;
    const totalTokens = Number.isFinite(Number(currentTokenUsage.total_tokens))
        ? Number(currentTokenUsage.total_tokens)
        : promptTokens + completionTokens;
    const pct = activeContextSize > 0
        ? Math.min(100, Math.round((totalTokens / activeContextSize) * 100))
        : 0;

    tokenUsageText.textContent = `${totalTokens.toLocaleString()} / ${ctxLabel} tokens (${pct}%)`;
    tokenUsageBarFill.style.width = `${pct}%`;
    tokenUsageBarFill.classList.toggle("is-warn", pct >= 75 && pct < 90);
    tokenUsageBarFill.classList.toggle("is-high", pct >= 90);
    if (tokenUsageBar) {
        tokenUsageBar.setAttribute("aria-valuenow", String(pct));
    }
    tokenUsageDetail.textContent = `Prompt ${promptTokens.toLocaleString()} · Completion ${completionTokens.toLocaleString()}`;
}

function syncThinkingToggle() {
    if (!thinkingToggleBtn || !thinkingToggleLabel) return;
    thinkingToggleBtn.classList.toggle("active", isThinkingEnabled);
    thinkingToggleBtn.setAttribute("aria-pressed", String(isThinkingEnabled));
    thinkingToggleLabel.textContent = isThinkingEnabled ? "Think: On" : "Think: Off";
}

try {
    isThinkingEnabled = localStorage.getItem(THINKING_STORAGE_KEY) === "true";
} catch (_err) {
    isThinkingEnabled = false;
}
syncThinkingToggle();
updateTokenUsageDisplay();

if (thinkingToggleBtn) {
    thinkingToggleBtn.addEventListener("click", function () {
        isThinkingEnabled = !isThinkingEnabled;
        try {
            localStorage.setItem(THINKING_STORAGE_KEY, String(isThinkingEnabled));
        } catch (_err) {
            // Ignore storage errors in restricted contexts
        }
        syncThinkingToggle();
    });
}

if (clear_chat_button) {
    clear_chat_button.addEventListener("click", function () {
        if (activeRequestController) {
            activeRequestController.abort();
            activeRequestController = null;
        }
        helper_chat_area.innerHTML = "";
        helper_holder_div.classList.remove("active");
        chat_session_id = "matrix_" + Date.now();
        currentTokenUsage = null;
        updateTokenUsageDisplay();
    });
}

// Escape raw HTML to prevent XSS before formatting markdown
function escapeHtml(str) {
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// Strip ANSI terminal color codes if model output contains any
function stripAnsi(str) {
    return str.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
}

// Format AI plain text / markdown into clean HTML for the chat bubble
function formatAiMessage(rawText) {
    if (!rawText) return "<p>No response received.</p>";

    let cleaned = stripAnsi(String(rawText)).trim();

    // Extract fenced code blocks first so their contents aren't altered
    const codeBlocks = [];
    cleaned = cleaned.replace(/```(\w*)\n?([\s\S]*?)```/g, function (_, lang, code) {
        const placeholder = `@@CODEBLOCK_${codeBlocks.length}@@`;
        const langBadge = lang ? `<span class="ai-code-lang">${escapeHtml(lang)}</span>` : "";
        codeBlocks.push(
            `<div class="ai-code-block">${langBadge}<pre><code>${escapeHtml(code.trim())}</code></pre></div>`
        );
        return placeholder;
    });

    // Escape remaining text
    cleaned = escapeHtml(cleaned);

    // Inline code `code`
    cleaned = cleaned.replace(/`([^`\n]+)`/g, '<code class="ai-inline-code">$1</code>');

    // Bold **text**
    cleaned = cleaned.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

    // Convert paragraphs and bullet lines
    const lines = cleaned.split("\n");
    let html = "";
    let inList = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();

        if (/^[-*•]\s+/.test(line)) {
            if (!inList) {
                html += '<ul class="ai-list">';
                inList = true;
            }
            html += `<li>${line.replace(/^[-*•]\s+/, "")}</li>`;
        } else {
            if (inList) {
                html += "</ul>";
                inList = false;
            }
            if (line === "") {
                html += '<div class="ai-spacer"></div>';
            } else {
                html += `<p class="ai-paragraph">${line}</p>`;
            }
        }
    }
    if (inList) {
        html += "</ul>";
    }

    // Restore code blocks
    codeBlocks.forEach(function (blockHtml, index) {
        html = html.replace(`@@CODEBLOCK_${index}@@`, blockHtml);
    });

    return html;
}

// Create and append a chat bubble to #helper-chat-area
function appendChatMessage(role, contentHtml, modelName) {
    helper_holder_div.classList.add("active");

    const msgDiv = document.createElement("div");
    msgDiv.className = `chat-message ${role === "user" ? "user-message" : "ai-message"}`;

    if (role === "ai") {
        const headerDiv = document.createElement("div");
        headerDiv.className = "ai-message-header";
        headerDiv.innerHTML = `<span class="ai-message-sparkle">✦</span><span class="ai-message-model">${escapeHtml(modelName || currentAiModel)}</span>`;

        const bodyDiv = document.createElement("div");
        bodyDiv.className = "ai-message-body";
        bodyDiv.innerHTML = contentHtml;

        msgDiv.appendChild(headerDiv);
        msgDiv.appendChild(bodyDiv);
    } else {
        msgDiv.textContent = contentHtml;
    }

    helper_chat_area.appendChild(msgDiv);
    helper_chat_area.scrollTop = helper_chat_area.scrollHeight;
    return msgDiv;
}

function isNearChatBottom() {
    return helper_chat_area.scrollHeight - helper_chat_area.scrollTop - helper_chat_area.clientHeight < 64;
}

function scrollChatIfPinned(wasPinned) {
    if (wasPinned) {
        helper_chat_area.scrollTop = helper_chat_area.scrollHeight;
    }
}

function syncComposerForModel() {
    const isImage = isImageModelSelected();
    if (thinkingToggleBtn) {
        thinkingToggleBtn.hidden = isImage;
    }
    if (imageSizeSelect) {
        imageSizeSelect.hidden = !isImage;
    }
    if (prompt_input) {
        prompt_input.placeholder = isImage
            ? "Describe the image to generate..."
            : "Ask Matrix Helper...";
    }
    updateTokenUsageDisplay();
}

if (imageSizeSelect) {
    imageSizeSelect.addEventListener("change", function () {
        updateTokenUsageDisplay();
    });
}

function openLightbox(image) {
    if (!imageLightbox || !lightboxImg || !image) return;
    lightboxImg.src = image.url;
    lightboxImg.alt = image.prompt || image.filename || "Generated image";
    if (lightboxCaption) {
        lightboxCaption.textContent = image.prompt || image.filename || "";
    }
    if (lightboxDownloadBtn) {
        lightboxDownloadBtn.href = image.url;
        lightboxDownloadBtn.download = image.filename || "generated.png";
    }
    imageLightbox.hidden = false;
}

function closeLightbox() {
    if (!imageLightbox || imageLightbox.hidden) return;
    imageLightbox.hidden = true;
    if (lightboxImg) {
        lightboxImg.src = "";
    }
}

if (lightboxCloseBtn) {
    lightboxCloseBtn.addEventListener("click", closeLightbox);
}

if (imageLightbox) {
    imageLightbox.addEventListener("click", function (e) {
        if (e.target === imageLightbox) {
            closeLightbox();
        }
    });
}

document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
        closeLightbox();
    }
});

function buildImageMetaText(image) {
    const parts = [];
    if (image.width && image.height) parts.push(`${image.width}×${image.height}`);
    if (image.steps) parts.push(`${image.steps} steps`);
    if (typeof image.duration_ms === "number" && image.duration_ms > 0) {
        parts.push(`${(image.duration_ms / 1000).toFixed(1)}s`);
    }
    return parts.join(" · ") || "PNG";
}

function renderGeneratedImageCard(container, image) {
    container.innerHTML = "";
    const card = document.createElement("div");
    card.className = "ai-image-card";

    const img = document.createElement("img");
    img.className = "ai-generated-image";
    img.src = image.url;
    img.alt = image.prompt || "Generated image";
    img.loading = "lazy";
    img.addEventListener("click", function () {
        openLightbox(image);
    });

    const footer = document.createElement("div");
    footer.className = "ai-image-footer";

    const meta = document.createElement("span");
    meta.className = "ai-image-meta";
    meta.textContent = buildImageMetaText(image);

    const actions = document.createElement("div");
    actions.className = "ai-image-actions";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "model-refresh-btn";
    openBtn.textContent = "View";
    openBtn.addEventListener("click", function () {
        openLightbox(image);
    });

    const downloadLink = document.createElement("a");
    downloadLink.className = "model-refresh-btn ai-image-action-link";
    downloadLink.href = image.url;
    downloadLink.download = image.filename || "generated.png";
    downloadLink.textContent = "Download";

    actions.appendChild(openBtn);
    actions.appendChild(downloadLink);
    footer.appendChild(meta);
    footer.appendChild(actions);
    card.appendChild(img);
    card.appendChild(footer);
    container.appendChild(card);
}

function renderGallery() {
    if (galleryCountBadge) {
        galleryCountBadge.textContent = String(galleryImages.length);
    }
    if (!helperGalleryGrid) return;
    helperGalleryGrid.innerHTML = "";

    if (galleryImages.length === 0) {
        const empty = document.createElement("p");
        empty.className = "helper-gallery-empty";
        empty.textContent = "No generated images yet.";
        helperGalleryGrid.appendChild(empty);
        return;
    }

    galleryImages.forEach(function (image) {
        const item = document.createElement("div");
        item.className = "gallery-item";

        const thumb = document.createElement("img");
        thumb.className = "gallery-item-thumb";
        thumb.src = image.url;
        thumb.alt = image.prompt || image.filename;
        thumb.loading = "lazy";
        thumb.addEventListener("click", function () {
            openLightbox(image);
        });

        const promptP = document.createElement("p");
        promptP.className = "gallery-item-prompt";
        promptP.textContent = image.prompt || image.filename;
        promptP.title = image.prompt || image.filename;

        const footer = document.createElement("div");
        footer.className = "gallery-item-footer";

        const metaSpan = document.createElement("span");
        metaSpan.textContent = image.width && image.height ? `${image.width}×${image.height}` : "PNG";

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "gallery-delete-btn";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async function () {
            delBtn.disabled = true;
            try {
                const res = await fetch(`/api/helper/images/${encodeURIComponent(image.filename)}`, {
                    method: "DELETE",
                });
                if (res.ok) {
                    galleryImages = galleryImages.filter(function (g) {
                        return g.filename !== image.filename;
                    });
                    renderGallery();
                } else {
                    delBtn.disabled = false;
                }
            } catch (_err) {
                delBtn.disabled = false;
            }
        });

        footer.appendChild(metaSpan);
        footer.appendChild(delBtn);
        item.appendChild(thumb);
        item.appendChild(promptP);
        item.appendChild(footer);
        helperGalleryGrid.appendChild(item);
    });
}

async function LoadGeneratedImages() {
    try {
        const res = await fetch("/api/helper/images");
        if (!res.ok) return;
        const data = await res.json();
        galleryImages = Array.isArray(data.images) ? data.images : [];
        renderGallery();
    } catch (_err) {
        // Ignore transient gallery fetch failures
    }
}

if (toggleGalleryBtn && helperGalleryPanel) {
    toggleGalleryBtn.addEventListener("click", function () {
        const nextHidden = !helperGalleryPanel.hidden;
        helperGalleryPanel.hidden = nextHidden;
        toggleGalleryBtn.setAttribute("aria-expanded", String(!nextHidden));
        if (!nextHidden) {
            LoadGeneratedImages();
        }
    });
}

if (closeGalleryBtn && helperGalleryPanel && toggleGalleryBtn) {
    closeGalleryBtn.addEventListener("click", function () {
        helperGalleryPanel.hidden = true;
        toggleGalleryBtn.setAttribute("aria-expanded", "false");
    });
}

async function sendImagePrompt(prompt, model) {
    prompt_input.value = "";
    appendChatMessage("user", prompt);

    const sizeStr = imageSizeSelect ? imageSizeSelect.value : "512x512";
    const [widthStr, heightStr] = sizeStr.split("x");
    const width = Number(widthStr) || 512;
    const height = Number(heightStr) || 512;

    const aiBubble = appendChatMessage(
        "ai",
        `<div class="ai-thinking"><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-text">Preparing image generation...</span></div>`,
        model
    );
    const aiBody = aiBubble.querySelector(".ai-message-body");

    isSendingPrompt = true;
    updateSendButtonState();

    const controller = new AbortController();
    activeRequestController = controller;

    function updateStatusText(text) {
        const textEl = aiBody.querySelector(".thinking-text");
        if (textEl && text) {
            textEl.textContent = text;
        }
    }

    function handleImageEvent(evt) {
        if (!evt || typeof evt !== "object") return;
        const pinned = isNearChatBottom();
        if (evt.type === "status") {
            updateStatusText(evt.detail || "Generating image...");
            return;
        }
        if (evt.type === "done" && evt.image) {
            renderGeneratedImageCard(aiBody, evt.image);
            scrollChatIfPinned(pinned);
            LoadGeneratedImages();
            return;
        }
        if (evt.type === "error") {
            aiBubble.classList.add("error-message");
            aiBody.innerHTML = `<p class="ai-error-text">${escapeHtml(evt.error || "Image generation failed.")}</p>`;
            scrollChatIfPinned(pinned);
        }
    }

    try {
        const response = await fetch("/api/helper/generate-image", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
                prompt: prompt,
                model: model,
                width: width,
                height: height,
                stream: true,
            }),
        });

        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("text/event-stream") && response.body) {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            const processLine = function (rawLine) {
                const line = rawLine.replace(/\r$/, "").trim();
                if (!line || !line.startsWith("data:")) return;
                const payload = line.slice(5).trim();
                if (!payload || payload === "[DONE]") return;
                try {
                    handleImageEvent(JSON.parse(payload));
                } catch (_err) {
                    // Ignore malformed SSE lines
                }
            };
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let nlIdx = buffer.indexOf("\n");
                while (nlIdx !== -1) {
                    processLine(buffer.slice(0, nlIdx));
                    buffer = buffer.slice(nlIdx + 1);
                    nlIdx = buffer.indexOf("\n");
                }
            }
            buffer += decoder.decode();
            if (buffer) processLine(buffer);
        } else {
            const data = await response.json();
            if (!response.ok || data.error || !data.image) {
                aiBubble.classList.add("error-message");
                aiBody.innerHTML = `<p class="ai-error-text">${escapeHtml(data.error || "Image generation failed.")}</p>`;
            } else {
                renderGeneratedImageCard(aiBody, data.image);
                LoadGeneratedImages();
            }
        }
    } catch (err) {
        if (err && err.name === "AbortError") {
            return;
        }
        console.error(err);
        aiBubble.classList.add("error-message");
        aiBody.innerHTML = `<p class="ai-error-text">Could not reach the server. Please check your connection.</p>`;
    } finally {
        if (activeRequestController === controller) {
            activeRequestController = null;
        }
        isSendingPrompt = false;
        updateSendButtonState();
    }
}

async function sendPrompt() {
    const prompt = prompt_input.value.trim();
    if (!prompt || !currentAiModel || isSendingPrompt) return;

    const model = currentAiModel;
    if (isImageModelSelected()) {
        await sendImagePrompt(prompt, model);
        return;
    }

    // Clear input and show user message bubble
    prompt_input.value = "";
    appendChatMessage("user", prompt);

    // Show AI loading indicator bubble
    const thinkingLabel =
        model === activeLoadedModel ? "Generating..." : "Loading model...";
    const aiBubble = appendChatMessage(
        "ai",
        `<div class="ai-thinking"><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-text">${thinkingLabel}</span></div>`,
        model
    );
    const aiBody = aiBubble.querySelector(".ai-message-body");

    isSendingPrompt = true;
    updateSendButtonState();

    const controller = new AbortController();
    activeRequestController = controller;

    let rawContent = "";
    let rawReasoning = "";
    let loadingEl = aiBody.querySelector(".ai-thinking");
    let reasoningDetails = null;
    let reasoningSummary = null;
    let reasoningPre = null;
    let toolStatusEl = null;
    let contentEl = null;
    let rafId = null;

    function removeLoadingIndicator() {
        if (loadingEl && loadingEl.parentNode) {
            loadingEl.remove();
            loadingEl = null;
        }
    }

    function ensureReasoningBlock() {
        if (reasoningDetails) return;
        removeLoadingIndicator();
        reasoningDetails = document.createElement("details");
        reasoningDetails.className = "ai-reasoning-block";
        reasoningSummary = document.createElement("summary");
        reasoningSummary.textContent = "Thinking...";
        reasoningPre = document.createElement("pre");
        reasoningPre.className = "ai-reasoning-text";
        reasoningDetails.appendChild(reasoningSummary);
        reasoningDetails.appendChild(reasoningPre);
        if (contentEl && contentEl.parentNode === aiBody) {
            aiBody.insertBefore(reasoningDetails, contentEl);
        } else {
            aiBody.appendChild(reasoningDetails);
        }
    }

    function ensureContentEl() {
        if (contentEl) return;
        removeLoadingIndicator();
        contentEl = document.createElement("div");
        contentEl.className = "ai-stream-content";
        aiBody.appendChild(contentEl);
    }

    function scheduleContentRender() {
        if (rafId !== null) return;
        rafId = requestAnimationFrame(function () {
            rafId = null;
            if (!contentEl) return;
            const pinned = isNearChatBottom();
            contentEl.innerHTML = formatAiMessage(rawContent);
            scrollChatIfPinned(pinned);
        });
    }

    function handleSseEvent(evt) {
        if (!evt || typeof evt !== "object") return;
        const pinned = isNearChatBottom();

        if (evt.type === "status") {
            if (typeof evt.context_size === "number" && evt.context_size > 0) {
                activeContextSize = evt.context_size;
                updateTokenUsageDisplay();
            }
            const textEl = loadingEl ? loadingEl.querySelector(".thinking-text") : null;
            if (textEl) {
                textEl.textContent = evt.status === "loading_model" ? "Loading model..." : "Generating...";
            }
            return;
        }

        if (evt.type === "tool") {
            removeLoadingIndicator();
            if (!toolStatusEl) {
                toolStatusEl = document.createElement("div");
                toolStatusEl.className = "ai-tool-status";
                aiBody.appendChild(toolStatusEl);
            }
            toolStatusEl.textContent = `Running: ${evt.command || evt.name || "command"}`;
            scrollChatIfPinned(pinned);
            return;
        }

        if (evt.type === "reasoning") {
            rawReasoning += evt.delta || "";
            ensureReasoningBlock();
            reasoningPre.textContent = rawReasoning;
            reasoningSummary.textContent = `Thinking (${rawReasoning.length} chars)...`;
            scrollChatIfPinned(pinned);
            return;
        }

        if (evt.type === "token") {
            if (toolStatusEl && toolStatusEl.parentNode) {
                toolStatusEl.remove();
                toolStatusEl = null;
            }
            rawContent += evt.delta || "";
            ensureContentEl();
            scheduleContentRender();
            return;
        }

        if (evt.type === "done") {
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
            removeLoadingIndicator();
            if (toolStatusEl && toolStatusEl.parentNode) {
                toolStatusEl.remove();
                toolStatusEl = null;
            }
            if (evt.reasoning && !rawReasoning) {
                rawReasoning = evt.reasoning;
                ensureReasoningBlock();
                reasoningPre.textContent = rawReasoning;
            }
            if (reasoningSummary) {
                reasoningSummary.textContent = "Thought process";
            }
            const finalText = typeof evt.message === "string" ? evt.message : rawContent;
            ensureContentEl();
            contentEl.innerHTML = formatAiMessage(finalText);
            activeLoadedModel = evt.model || model;
            if (typeof evt.context_size === "number" && evt.context_size > 0) {
                activeContextSize = evt.context_size;
            }
            if (evt.usage) {
                currentTokenUsage = evt.usage;
            }
            updateTokenUsageDisplay();
            scrollChatIfPinned(pinned);
            return;
        }

        if (evt.type === "error") {
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
            aiBubble.classList.add("error-message");
            aiBody.innerHTML = `<p class="ai-error-text">${escapeHtml(evt.error || "Failed to get response from server.")}</p>`;
            scrollChatIfPinned(pinned);
        }
    }

    try {
        const response = await fetch("/api/send-prompt", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            signal: controller.signal,
            body: JSON.stringify({
                prompt: prompt,
                model: model,
                session_id: chat_session_id,
                stream: true,
                enable_thinking: isThinkingEnabled,
            }),
        });

        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("text/event-stream") && response.body) {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            const processLine = function (rawLine) {
                const line = rawLine.replace(/\r$/, "").trim();
                if (!line || !line.startsWith("data:")) return;
                const payload = line.slice(5).trim();
                if (!payload || payload === "[DONE]") return;
                try {
                    handleSseEvent(JSON.parse(payload));
                } catch (_err) {
                    // Ignore malformed SSE lines
                }
            };

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let nlIdx = buffer.indexOf("\n");
                while (nlIdx !== -1) {
                    processLine(buffer.slice(0, nlIdx));
                    buffer = buffer.slice(nlIdx + 1);
                    nlIdx = buffer.indexOf("\n");
                }
            }
            buffer += decoder.decode();
            if (buffer) {
                processLine(buffer);
            }
        } else {
            const data = await response.json();
            if (!response.ok || data.error) {
                aiBubble.classList.add("error-message");
                aiBody.innerHTML = `<p class="ai-error-text">${escapeHtml(data.error || "Failed to get response from server.")}</p>`;
            } else {
                activeLoadedModel = data.model || model;
                if (typeof data.context_size === "number" && data.context_size > 0) {
                    activeContextSize = data.context_size;
                }
                if (data.usage) {
                    currentTokenUsage = data.usage;
                }
                updateTokenUsageDisplay();
                aiBody.innerHTML = formatAiMessage(data.message);
            }
        }
    } catch (err) {
        if (err && err.name === "AbortError") {
            return;
        }
        console.error(err);
        aiBubble.classList.add("error-message");
        aiBody.innerHTML = `<p class="ai-error-text">Could not reach the server. Please check your connection.</p>`;
    } finally {
        if (activeRequestController === controller) {
            activeRequestController = null;
        }
        isSendingPrompt = false;
        updateSendButtonState();
    }
}

send_prompt_button.addEventListener("click", sendPrompt);

// Allow pressing Enter (without Shift) to send the prompt
prompt_input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendPrompt();
    }
});

updateSendButtonState();
LoadHelperModels();
LoadGeneratedImages();
