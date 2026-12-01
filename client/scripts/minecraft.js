// =============================================================================
// Minecraft Servers & playit.gg Dashboard Controller
// =============================================================================

const mc_cards_div = document.getElementById("mc-cards");
const add_mc_card = document.getElementById("add-mc-card");
const new_mc_button = document.getElementById("new-mc-button");

// Status bar elements
const mc_docker_dot = document.getElementById("mc-docker-dot");
const mc_docker_status = document.getElementById("mc-docker-status");
const mc_playit_dot = document.getElementById("mc-playit-dot");
const mc_playit_status = document.getElementById("mc-playit-status");
const mc_playit_start_btn = document.getElementById("mc-playit-start-btn");
const mc_playit_stop_btn = document.getElementById("mc-playit-stop-btn");
const mc_playit_logs_btn = document.getElementById("mc-playit-logs-btn");
const mc_claim_banner = document.getElementById("mc-claim-banner");
const mc_claim_link = document.getElementById("mc-claim-link");
const mc_alert_banner = document.getElementById("mc-alert-banner");

// New Server Overlay
const new_mc_overlay = document.getElementById("new-mc-overlay");
const close_new_mc_btn = document.getElementById("close-new-mc-overlay-button");
const mc_edition_java_btn = document.getElementById("mc-edition-java-btn");
const mc_edition_bedrock_btn = document.getElementById("mc-edition-bedrock-btn");
const mc_java_software_field = document.getElementById("mc-java-software-field");
const mc_name_input = document.getElementById("mc-name-input");
const mc_software_select = document.getElementById("mc-software-select");
const mc_version_input = document.getElementById("mc-version-input");
const mc_port_input = document.getElementById("mc-port-input");
const mc_memory_input = document.getElementById("mc-memory-input");
const mc_gamemode_select = document.getElementById("mc-gamemode-select");
const mc_difficulty_select = document.getElementById("mc-difficulty-select");
const mc_max_players_input = document.getElementById("mc-max-players-input");
const mc_playit_address_input = document.getElementById("mc-playit-address-input");
const mc_eula_checkbox = document.getElementById("mc-eula-checkbox");
const mc_create_feedback = document.getElementById("mc-create-feedback");
const mc_create_submit_btn = document.getElementById("mc-create-submit-btn");

// Manage Server Overlay
const manage_mc_overlay = document.getElementById("manage-mc-overlay");
const close_manage_mc_btn = document.getElementById("close-manage-mc-overlay-button");
const delete_manage_mc_btn = document.getElementById("delete-manage-mc-overlay-button");
const mc_delete_files_checkbox = document.getElementById("mc-delete-files-checkbox");
const mc_manage_name = document.getElementById("mc-manage-name");
const mc_manage_badge = document.getElementById("mc-manage-badge");
const mc_manage_status = document.getElementById("mc-manage-status");
const mc_manage_port = document.getElementById("mc-manage-port");
const mc_manage_version = document.getElementById("mc-manage-version");
const mc_manage_cpu = document.getElementById("mc-manage-cpu");
const mc_manage_mem = document.getElementById("mc-manage-mem");
const mc_manage_dir = document.getElementById("mc-manage-dir");
const mc_manage_playit_input = document.getElementById("mc-manage-playit-input");
const mc_manage_playit_save_btn = document.getElementById("mc-manage-playit-save-btn");
const mc_manage_playit_copy_btn = document.getElementById("mc-manage-playit-copy-btn");
const mc_manage_feedback = document.getElementById("mc-manage-feedback");
const mc_start_btn = document.getElementById("mc-start-btn");
const mc_stop_btn = document.getElementById("mc-stop-btn");
const mc_restart_btn = document.getElementById("mc-restart-btn");

// Console & Properties Tabs
const mc_tab_buttons = document.querySelectorAll(".mc-tab-btn");
const mc_overview_panel = document.getElementById("mc-tab-overview");
const mc_console_panel = document.getElementById("mc-tab-console");
const mc_props_panel = document.getElementById("mc-tab-properties");
const mc_console_output = document.getElementById("mc-console-output");
const mc_command_input = document.getElementById("mc-command-input");
const mc_command_send_btn = document.getElementById("mc-command-send-btn");
const mc_console_feedback = document.getElementById("mc-console-feedback");
const mc_props_motd = document.getElementById("mc-prop-motd");
const mc_props_gamemode = document.getElementById("mc-prop-gamemode");
const mc_props_difficulty = document.getElementById("mc-prop-difficulty");
const mc_props_max_players = document.getElementById("mc-prop-max-players");
const mc_props_whitelist = document.getElementById("mc-prop-whitelist");
const mc_props_online_mode = document.getElementById("mc-prop-online-mode");
const mc_props_save_btn = document.getElementById("mc-props-save-btn");
const mc_props_feedback = document.getElementById("mc-props-feedback");

// playit.gg Logs Overlay
const playit_logs_overlay = document.getElementById("playit-logs-overlay");
const close_playit_logs_btn = document.getElementById("close-playit-logs-overlay-button");
const playit_logs_output = document.getElementById("playit-logs-output");

let mc_servers = [];
let mc_selected_edition = "java";
let mc_current_server_id = null;
let mc_log_stream = null;

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function SetDotClass(dot_element, state_class) {
    if (!dot_element) {
        return;
    }
    dot_element.classList.remove("online", "offline", "errored", "launching", "stopping");
    if (state_class) {
        dot_element.classList.add(state_class);
    }
}

function ShowMcAlert(message) {
    if (!mc_alert_banner) {
        return;
    }
    if (!message) {
        mc_alert_banner.style.display = "none";
        mc_alert_banner.textContent = "";
        return;
    }
    mc_alert_banner.style.display = "block";
    mc_alert_banner.textContent = message;
}

function CopyTextToClipboard(text, button_el) {
    if (!text) {
        return;
    }
    navigator.clipboard.writeText(text).then(() => {
        if (button_el) {
            const original = button_el.textContent;
            button_el.textContent = "Copied";
            setTimeout(() => {
                button_el.textContent = original;
            }, 1400);
        }
    }).catch(() => {
        // Ignore clipboard errors on non-HTTPS origins
    });
}

// -----------------------------------------------------------------------------
// Health & playit.gg Status
// -----------------------------------------------------------------------------

async function RefreshMcHealth() {
    try {
        const res = await fetch("/api/mc/health");
        if (!res.ok) {
            return;
        }
        const data = await res.json();

        // Docker status
        if (data.docker && data.docker.running) {
            SetDotClass(mc_docker_dot, "online");
            mc_docker_status.textContent = `Ready (v${data.docker.version})`;
            ShowMcAlert(null);
        } else if (data.docker && data.docker.installed) {
            SetDotClass(mc_docker_dot, "errored");
            mc_docker_status.textContent = "Daemon Unreachable";
            ShowMcAlert(data.docker.error);
        } else {
            SetDotClass(mc_docker_dot, "offline");
            mc_docker_status.textContent = "Not Installed";
            ShowMcAlert("Docker is required on your Ubuntu server to run Java and Bedrock containers.");
        }

        // playit.gg status
        if (data.playit && !data.playit.installed) {
            SetDotClass(mc_playit_dot, "offline");
            mc_playit_status.textContent = "Not Installed";
            mc_playit_start_btn.disabled = true;
            mc_playit_stop_btn.disabled = true;
        } else if (data.playit && data.playit.running) {
            SetDotClass(mc_playit_dot, "online");
            mc_playit_status.textContent = data.playit.managed
                ? `Running (PID ${data.playit.pid})`
                : data.playit.pid
                    ? `Running (System PID ${data.playit.pid})`
                    : "Running (System Service)";
            mc_playit_start_btn.disabled = true;
            mc_playit_stop_btn.disabled = !data.playit.managed;
        } else {
            SetDotClass(mc_playit_dot, "offline");
            mc_playit_status.textContent = "Stopped";
            mc_playit_start_btn.disabled = false;
            mc_playit_stop_btn.disabled = true;
        }

        // Claim URL banner if playit needs account linking
        if (data.playit && data.playit.claimUrl) {
            mc_claim_banner.style.display = "flex";
            mc_claim_link.href = data.playit.claimUrl;
            mc_claim_link.textContent = data.playit.claimUrl;
        } else {
            mc_claim_banner.style.display = "none";
        }
    } catch (err) {
        console.error("Failed to fetch Minecraft health:", err);
    }
}

mc_playit_start_btn.addEventListener("click", async () => {
    mc_playit_start_btn.disabled = true;
    try {
        const res = await fetch("/api/mc/playit/start", { method: "POST" });
        const data = await res.json();
        if (!res.ok) {
            ShowMcAlert(data.error || "Failed to start playit.gg agent.");
        } else {
            ShowMcAlert(null);
        }
    } catch (_err) {
        ShowMcAlert("Network error starting playit.gg agent.");
    }
    await RefreshMcHealth();
});

mc_playit_stop_btn.addEventListener("click", async () => {
    mc_playit_stop_btn.disabled = true;
    try {
        const res = await fetch("/api/mc/playit/stop", { method: "POST" });
        const data = await res.json();
        if (!res.ok) {
            ShowMcAlert(data.error || "Failed to stop playit.gg agent.");
        }
    } catch (_err) {
        ShowMcAlert("Network error stopping playit.gg agent.");
    }
    await RefreshMcHealth();
});

// -----------------------------------------------------------------------------
// Server List & Cards
// -----------------------------------------------------------------------------

function CreateMcServerCard(server) {
    const card = document.createElement("article");
    card.classList.add("server-card");
    card.dataset.mc_id = server.id;

    const header = document.createElement("div");
    header.classList.add("mc-card-header");

    const title = document.createElement("h3");
    title.classList.add("pm2-card-name");
    title.textContent = server.name;

    const badge = document.createElement("span");
    badge.classList.add("mc-edition-badge", server.edition);
    badge.textContent = server.edition === "java" ? "Java" : "Bedrock";

    header.appendChild(title);
    header.appendChild(badge);

    const meta = document.createElement("div");
    meta.classList.add("mc-card-meta");

    const port_line = document.createElement("p");
    port_line.classList.add("mc-card-sub");
    port_line.textContent = `${server.software} • ${server.version} • :${server.port}/${server.protocol}`;
    meta.appendChild(port_line);

    if (server.playitAddress) {
        const addr_row = document.createElement("div");
        addr_row.classList.add("mc-card-address-row");

        const addr_text = document.createElement("span");
        addr_text.classList.add("mc-card-address");
        addr_text.textContent = server.playitAddress;

        const copy_btn = document.createElement("button");
        copy_btn.type = "button";
        copy_btn.classList.add("mc-copy-mini");
        copy_btn.textContent = "Copy";
        copy_btn.addEventListener("click", (event) => {
            event.stopPropagation();
            CopyTextToClipboard(server.playitAddress, copy_btn);
        });

        addr_row.appendChild(addr_text);
        addr_row.appendChild(copy_btn);
        meta.appendChild(addr_row);
    }

    const status_div = document.createElement("div");
    status_div.classList.add("status");

    const status_circle = document.createElement("div");
    status_circle.classList.add("status-circle");
    if (server.status === "online") {
        status_circle.classList.add("online");
    } else if (server.status === "launching") {
        status_circle.classList.add("launching");
    } else if (server.status === "errored") {
        status_circle.classList.add("errored");
    } else {
        status_circle.classList.add("offline");
    }

    const status_txt = document.createElement("p");
    status_txt.textContent = server.jobMessage
        ? server.jobMessage
        : server.status === "online"
            ? `Online • ${server.memoryUsage}`
            : server.status.charAt(0).toUpperCase() + server.status.slice(1);

    status_div.appendChild(status_circle);
    status_div.appendChild(status_txt);

    const manage_btn = document.createElement("button");
    manage_btn.type = "button";
    manage_btn.classList.add("edit-server-button");
    manage_btn.textContent = "Manage";
    manage_btn.addEventListener("click", () => {
        OpenManageMcOverlay(server.id);
    });

    card.appendChild(header);
    card.appendChild(meta);
    card.appendChild(status_div);
    card.appendChild(manage_btn);

    return card;
}

async function GetMinecraftData() {
    try {
        await RefreshMcHealth();
        const res = await fetch("/api/mc/servers");
        if (!res.ok) {
            return;
        }
        const data = await res.json();
        mc_servers = data.servers || [];

        Array.from(mc_cards_div.children).forEach((child) => {
            if (child !== add_mc_card) {
                child.remove();
            }
        });

        mc_servers.forEach((server) => {
            const card = CreateMcServerCard(server);
            mc_cards_div.appendChild(card);
        });

        if (mc_current_server_id && manage_mc_overlay.classList.contains("appear")) {
            UpdateManageMcOverlayDetails();
        }
    } catch (err) {
        console.error("Failed to fetch Minecraft servers:", err);
    }
}

setInterval(() => {
    if (typeof current_page !== "undefined" && current_page === "minecraft") {
        GetMinecraftData();
    }
}, 4000);

// -----------------------------------------------------------------------------
// New Server Overlay
// -----------------------------------------------------------------------------

function SelectMcEdition(edition) {
    mc_selected_edition = edition;

    if (edition === "java") {
        mc_edition_java_btn.classList.add("active");
        mc_edition_bedrock_btn.classList.remove("active");
        mc_java_software_field.style.display = "flex";
        mc_port_input.value = "25565";
        mc_memory_input.value = "2048";
    } else {
        mc_edition_bedrock_btn.classList.add("active");
        mc_edition_java_btn.classList.remove("active");
        mc_java_software_field.style.display = "none";
        mc_port_input.value = "19132";
        mc_memory_input.value = "1024";
    }
}

mc_edition_java_btn.addEventListener("click", () => SelectMcEdition("java"));
mc_edition_bedrock_btn.addEventListener("click", () => SelectMcEdition("bedrock"));

function OpenNewMcOverlay() {
    mc_create_feedback.textContent = "";
    mc_create_feedback.classList.remove("success");
    mc_name_input.value = "";
    mc_version_input.value = "LATEST";
    mc_playit_address_input.value = "";
    mc_max_players_input.value = "10";
    mc_eula_checkbox.checked = false;
    SelectMcEdition("java");

    overlay_shadow.classList.add("appear");
    new_mc_overlay.classList.add("appear");
    ToggleAreaScroll(true);
}

function CloseNewMcOverlay() {
    overlay_shadow.classList.remove("appear");
    new_mc_overlay.classList.remove("appear");
    ToggleAreaScroll(false);
}

new_mc_button.addEventListener("click", OpenNewMcOverlay);
close_new_mc_btn.addEventListener("click", CloseNewMcOverlay);

mc_create_submit_btn.addEventListener("click", async () => {
    mc_create_feedback.classList.remove("success");
    mc_create_feedback.textContent = "";

    const payload = {
        name: mc_name_input.value.trim(),
        edition: mc_selected_edition,
        software: mc_selected_edition === "java" ? mc_software_select.value : "BEDROCK",
        version: mc_version_input.value.trim() || "LATEST",
        port: Number(mc_port_input.value),
        memoryMb: Number(mc_memory_input.value),
        gamemode: mc_gamemode_select.value,
        difficulty: mc_difficulty_select.value,
        maxPlayers: Number(mc_max_players_input.value) || 10,
        playitAddress: mc_playit_address_input.value.trim(),
        eulaAccepted: mc_eula_checkbox.checked,
    };

    mc_create_submit_btn.disabled = true;
    mc_create_submit_btn.textContent = "Creating...";

    try {
        const res = await fetch("/api/mc/servers", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        const data = await res.json();

        if (!res.ok) {
            mc_create_feedback.textContent = data.error || "Failed to create server.";
        } else {
            CloseNewMcOverlay();
            await GetMinecraftData();
        }
    } catch (_err) {
        mc_create_feedback.textContent = "Network error while creating server.";
    } finally {
        mc_create_submit_btn.disabled = false;
        mc_create_submit_btn.textContent = "Create & Start Server";
    }
});

// -----------------------------------------------------------------------------
// Manage Server Overlay (Overview, Live Console, Properties)
// -----------------------------------------------------------------------------

function StopMcLogStream() {
    if (mc_log_stream) {
        mc_log_stream.close();
        mc_log_stream = null;
    }
}

function StartMcLogStream(server_id) {
    StopMcLogStream();
    mc_console_output.textContent = "Connecting to server console...\n";

    mc_log_stream = new EventSource(`/api/mc/servers/${encodeURIComponent(server_id)}/logs/stream`);
    let first_line = true;

    mc_log_stream.onmessage = (event) => {
        try {
            const payload = JSON.parse(event.data);
            if (first_line) {
                mc_console_output.textContent = "";
                first_line = false;
            }
            mc_console_output.textContent += `${payload.line}\n`;
            mc_console_output.scrollTop = mc_console_output.scrollHeight;
        } catch (_err) {
            // Ignore malformed SSE frames
        }
    };

    mc_log_stream.onerror = () => {
        StopMcLogStream();
    };
}

function SwitchMcTab(tab_name) {
    mc_tab_buttons.forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.mcTab === tab_name);
    });

    mc_overview_panel.classList.toggle("active", tab_name === "overview");
    mc_console_panel.classList.toggle("active", tab_name === "console");
    mc_props_panel.classList.toggle("active", tab_name === "properties");

    if (tab_name === "console" && mc_current_server_id) {
        StartMcLogStream(mc_current_server_id);
    } else {
        StopMcLogStream();
    }

    if (tab_name === "properties" && mc_current_server_id) {
        LoadMcProperties(mc_current_server_id);
    }
}

mc_tab_buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
        SwitchMcTab(btn.dataset.mcTab);
    });
});

function UpdateManageMcOverlayDetails() {
    const server = mc_servers.find((s) => s.id === mc_current_server_id);
    if (!server) {
        return;
    }

    mc_manage_name.textContent = server.name;
    mc_manage_badge.textContent = server.edition === "java" ? "Java" : "Bedrock";
    mc_manage_badge.className = `mc-edition-badge ${server.edition}`;
    mc_manage_status.textContent = server.jobMessage || server.status;
    mc_manage_port.textContent = `${server.port} (${server.protocol})`;
    mc_manage_version.textContent = `${server.software} ${server.version}`;
    mc_manage_cpu.textContent = server.cpu || "0%";
    mc_manage_mem.textContent = `${server.memoryUsage || "0 MiB"} / ${server.memoryMb} MB`;
    mc_manage_dir.textContent = server.dataDir;

    if (document.activeElement !== mc_manage_playit_input) {
        mc_manage_playit_input.value = server.playitAddress || "";
    }
}

function OpenManageMcOverlay(server_id) {
    mc_current_server_id = server_id;
    mc_manage_feedback.textContent = "";
    mc_manage_feedback.classList.remove("success");
    mc_console_feedback.textContent = "";
    mc_props_feedback.textContent = "";
    mc_delete_files_checkbox.checked = false;

    UpdateManageMcOverlayDetails();
    SwitchMcTab("overview");

    overlay_shadow.classList.add("appear");
    manage_mc_overlay.classList.add("appear");
    ToggleAreaScroll(true);
}

function CloseManageMcOverlay() {
    StopMcLogStream();
    mc_current_server_id = null;
    overlay_shadow.classList.remove("appear");
    manage_mc_overlay.classList.remove("appear");
    ToggleAreaScroll(false);
}

close_manage_mc_btn.addEventListener("click", CloseManageMcOverlay);

async function RunMcLifecycleAction(action) {
    if (!mc_current_server_id) {
        return;
    }
    mc_manage_feedback.classList.remove("success");
    mc_manage_feedback.textContent = `${action.charAt(0).toUpperCase() + action.slice(1)}ing server...`;

    try {
        const res = await fetch(`/api/mc/servers/${encodeURIComponent(mc_current_server_id)}/${action}`, {
            method: "POST",
        });
        const data = await res.json();
        if (!res.ok) {
            mc_manage_feedback.textContent = data.error || `Failed to ${action} server.`;
        } else {
            mc_manage_feedback.classList.add("success");
            mc_manage_feedback.textContent = data.message || "Done.";
            await GetMinecraftData();
        }
    } catch (_err) {
        mc_manage_feedback.textContent = `Network error during ${action}.`;
    }
}

mc_start_btn.addEventListener("click", () => RunMcLifecycleAction("start"));
mc_stop_btn.addEventListener("click", () => RunMcLifecycleAction("stop"));
mc_restart_btn.addEventListener("click", () => RunMcLifecycleAction("restart"));

delete_manage_mc_btn.addEventListener("click", async () => {
    if (!mc_current_server_id) {
        return;
    }
    const server = mc_servers.find((s) => s.id === mc_current_server_id);
    const delete_files = mc_delete_files_checkbox.checked;
    const warning = delete_files
        ? `Delete "${server ? server.name : "this server"}" AND permanently wipe its world files?`
        : `Remove "${server ? server.name : "this server"}" container? (World files on disk will be kept.)`;

    if (!window.confirm(warning)) {
        return;
    }

    try {
        const res = await fetch(
            `/api/mc/servers/${encodeURIComponent(mc_current_server_id)}?deleteFiles=${delete_files ? "true" : "false"}`,
            { method: "DELETE" }
        );
        const data = await res.json();
        if (!res.ok) {
            mc_manage_feedback.textContent = data.error || "Failed to delete server.";
            return;
        }
        CloseManageMcOverlay();
        await GetMinecraftData();
    } catch (_err) {
        mc_manage_feedback.textContent = "Network error deleting server.";
    }
});

mc_manage_playit_save_btn.addEventListener("click", async () => {
    if (!mc_current_server_id) {
        return;
    }
    try {
        const res = await fetch(`/api/mc/servers/${encodeURIComponent(mc_current_server_id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ playitAddress: mc_manage_playit_input.value.trim() }),
        });
        if (res.ok) {
            mc_manage_feedback.classList.add("success");
            mc_manage_feedback.textContent = "Saved playit.gg public address.";
            await GetMinecraftData();
        }
    } catch (_err) {
        mc_manage_feedback.classList.remove("success");
        mc_manage_feedback.textContent = "Failed to save address.";
    }
});

mc_manage_playit_copy_btn.addEventListener("click", () => {
    CopyTextToClipboard(mc_manage_playit_input.value.trim(), mc_manage_playit_copy_btn);
});

// Console command submission
async function SendMcCommand() {
    if (!mc_current_server_id) {
        return;
    }
    const cmd = mc_command_input.value.trim();
    if (!cmd) {
        return;
    }

    mc_console_feedback.classList.remove("success");
    mc_console_feedback.textContent = "Sending...";

    try {
        const res = await fetch(`/api/mc/servers/${encodeURIComponent(mc_current_server_id)}/command`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ command: cmd }),
        });
        const data = await res.json();
        if (!res.ok) {
            mc_console_feedback.textContent = data.error || "Command failed.";
        } else {
            mc_console_feedback.classList.add("success");
            mc_console_feedback.textContent = data.output || "Command sent.";
            mc_command_input.value = "";
        }
    } catch (_err) {
        mc_console_feedback.textContent = "Network error sending command.";
    }
}

mc_command_send_btn.addEventListener("click", SendMcCommand);
mc_command_input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        event.preventDefault();
        SendMcCommand();
    }
});

// Properties Editor
async function LoadMcProperties(server_id) {
    mc_props_feedback.classList.remove("success");
    mc_props_feedback.textContent = "Loading server.properties...";

    try {
        const res = await fetch(`/api/mc/servers/${encodeURIComponent(server_id)}/properties`);
        const data = await res.json();
        if (!res.ok) {
            mc_props_feedback.textContent = data.error || "Could not load properties.";
            return;
        }

        const props = data.properties || {};
        mc_props_motd.value = props.motd || props["server-name"] || "";
        mc_props_gamemode.value = props.gamemode || "survival";
        mc_props_difficulty.value = props.difficulty || "normal";
        mc_props_max_players.value = props["max-players"] || "10";
        mc_props_whitelist.checked = props["white-list"] === "true" || props["allow-list"] === "true";
        mc_props_online_mode.checked = props["online-mode"] !== "false";
        mc_props_feedback.textContent = "";
    } catch (_err) {
        mc_props_feedback.textContent = "Network error reading server.properties.";
    }
}

mc_props_save_btn.addEventListener("click", async () => {
    if (!mc_current_server_id) {
        return;
    }
    const server = mc_servers.find((s) => s.id === mc_current_server_id);
    const is_bedrock = server && server.edition === "bedrock";

    const updates = is_bedrock
        ? {
            "server-name": mc_props_motd.value.trim(),
            gamemode: mc_props_gamemode.value,
            difficulty: mc_props_difficulty.value,
            "max-players": String(Number(mc_props_max_players.value) || 10),
            "allow-list": mc_props_whitelist.checked ? "true" : "false",
            "online-mode": mc_props_online_mode.checked ? "true" : "false",
        }
        : {
            motd: mc_props_motd.value.trim(),
            gamemode: mc_props_gamemode.value,
            difficulty: mc_props_difficulty.value,
            "max-players": String(Number(mc_props_max_players.value) || 10),
            "white-list": mc_props_whitelist.checked ? "true" : "false",
            "online-mode": mc_props_online_mode.checked ? "true" : "false",
        };

    try {
        const res = await fetch(`/api/mc/servers/${encodeURIComponent(mc_current_server_id)}/properties`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ properties: updates }),
        });
        const data = await res.json();
        if (!res.ok) {
            mc_props_feedback.classList.remove("success");
            mc_props_feedback.textContent = data.error || "Failed to save properties.";
        } else {
            mc_props_feedback.classList.add("success");
            mc_props_feedback.textContent = data.message;
        }
    } catch (_err) {
        mc_props_feedback.classList.remove("success");
        mc_props_feedback.textContent = "Network error saving properties.";
    }
});

// -----------------------------------------------------------------------------
// playit.gg Logs Overlay
// -----------------------------------------------------------------------------

async function OpenPlayitLogsOverlay() {
    playit_logs_output.textContent = "Loading playit.gg logs...";
    overlay_shadow.classList.add("appear");
    playit_logs_overlay.classList.add("appear");
    ToggleAreaScroll(true);

    try {
        const res = await fetch("/api/mc/playit/status");
        const data = await res.json();
        const lines = (data.logs || []).map((entry) => entry.line);
        playit_logs_output.textContent =
            lines.length > 0
                ? lines.join("\n")
                : "No logs captured yet. Start the playit.gg agent from the status bar to view output here.";
    } catch (_err) {
        playit_logs_output.textContent = "Failed to load playit.gg logs.";
    }
}

function ClosePlayitLogsOverlay() {
    overlay_shadow.classList.remove("appear");
    playit_logs_overlay.classList.remove("appear");
    ToggleAreaScroll(false);
}

mc_playit_logs_btn.addEventListener("click", OpenPlayitLogsOverlay);
close_playit_logs_btn.addEventListener("click", ClosePlayitLogsOverlay);
