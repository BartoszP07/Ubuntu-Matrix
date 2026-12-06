// Helper AI Model Selector
const modelSelector = document.getElementById("model-selector");
const modelSelectorBtn = document.getElementById("model-selector-btn");
const selectedModelLabel = document.getElementById("selected-model-label");
const modelOptionsList = document.getElementById("model-options-list");
const refreshModelsBtn = document.getElementById("refresh-models-btn");
const selectDefaultModelBtn = document.getElementById("select-default-model-btn");
const defaultModelFooterLabel = document.getElementById("default-model-footer-label");

const MODEL_STORAGE_KEY = "matrix_helper_model";
let currentAiModel = "";
let activeLoadedModel = "";
let defaultAiModel = "";
let loadedModels = [];
let isLoadingModels = false;
let isSavingDefault = false;
let isSendingPrompt = false;

function closeModelDropdown() {
    if (!modelSelector || !modelSelectorBtn) return;
    modelSelector.classList.remove("open");
    modelSelectorBtn.setAttribute("aria-expanded", "false");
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

function buildModelTag(model) {
    const parts = [];
    if (model.quantization_level) parts.push(model.quantization_level);
    const sizeText = formatModelSize(model.size);
    if (sizeText) parts.push(sizeText);
    if (model.name === defaultAiModel) parts.push("Default");
    if (model.active) parts.push("Loaded");
    return parts.length > 0 ? parts.join(" • ") : "Local • GGUF";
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

function renderModelOptions() {
    if (!modelOptionsList) return;
    modelOptionsList.innerHTML = "";

    loadedModels.forEach(function (model) {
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

        const nameSpan = document.createElement("span");
        nameSpan.className = "model-option-name";
        nameSpan.textContent = model.name;

        const tagSpan = document.createElement("span");
        tagSpan.className = "model-option-tag";
        tagSpan.textContent = buildModelTag(model);

        const checkSpan = document.createElement("span");
        checkSpan.className = "model-option-check";
        checkSpan.textContent = "✓";

        infoSpan.appendChild(nameSpan);
        infoSpan.appendChild(tagSpan);
        btn.appendChild(infoSpan);
        btn.appendChild(checkSpan);

        btn.addEventListener("click", function (e) {
            e.stopPropagation();
            selectModel(model.name);
            closeModelDropdown();
        });

        const isDefault = model.name === defaultAiModel;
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

        row.appendChild(btn);
        row.appendChild(starBtn);
        modelOptionsList.appendChild(row);
    });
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
        let chosen = availableNames[0];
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
        const isOpen = modelSelector.classList.toggle("open");
        modelSelectorBtn.setAttribute("aria-expanded", String(isOpen));
    });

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
                closeModelDropdown();
            }
        });
    }

    document.addEventListener("click", function (e) {
        if (!modelSelector.contains(e.target)) {
            closeModelDropdown();
        }
    });

    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
            closeModelDropdown();
        }
    });
}

// Chat Formatting & Server Communication
const send_prompt_button = document.getElementById("send-prompt-btn");
const clear_chat_button = document.getElementById("clear-chat-btn");
const prompt_input = document.getElementById("prompt-input");
const helper_holder_div = document.getElementById("helper-holder-div");
const helper_chat_area = document.getElementById("helper-chat-area");

// Unique chat session ID per page load (or reset when clearing chat)
let chat_session_id = "matrix_" + Date.now();

if (clear_chat_button) {
    clear_chat_button.addEventListener("click", function () {
        helper_chat_area.innerHTML = "";
        helper_holder_div.classList.remove("active");
        chat_session_id = "matrix_" + Date.now();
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

async function sendPrompt() {
    const prompt = prompt_input.value.trim();
    if (!prompt || !currentAiModel || isSendingPrompt) return;

    const model = currentAiModel;

    // Clear input and show user message bubble
    prompt_input.value = "";
    appendChatMessage("user", prompt);

    // Show AI loading indicator bubble
    const thinkingLabel =
        model === activeLoadedModel ? "Thinking..." : "Loading model & thinking...";
    const aiBubble = appendChatMessage(
        "ai",
        `<div class="ai-thinking"><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-text">${thinkingLabel}</span></div>`,
        model
    );
    const aiBody = aiBubble.querySelector(".ai-message-body");

    isSendingPrompt = true;
    updateSendButtonState();

    try {
        const response = await fetch("/api/send-prompt", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                prompt: prompt,
                model: model,
                session_id: chat_session_id,
            }),
        });

        const data = await response.json();

        if (!response.ok || data.error) {
            aiBubble.classList.add("error-message");
            aiBody.innerHTML = `<p class="ai-error-text">${escapeHtml(data.error || "Failed to get response from server.")}</p>`;
        } else {
            activeLoadedModel = model;
            aiBody.innerHTML = formatAiMessage(data.message);
        }
    } catch (err) {
        console.error(err);
        aiBubble.classList.add("error-message");
        aiBody.innerHTML = `<p class="ai-error-text">Could not reach the server. Please check your connection.</p>`;
    } finally {
        isSendingPrompt = false;
        updateSendButtonState();
        helper_chat_area.scrollTop = helper_chat_area.scrollHeight;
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
