// Get elements

// Handle the server cards
const pm2_cards_div = document.getElementById("pm2-cards");
const add_server_card = document.getElementById("add-server-card");
const statuses = ["online", "stopped", "errored", "launching", "stopping"];
let pm2_servers = [];

// Get all the card edit buttons -- also gotten when new cards are made
let edit_server_buttons;

// Get the overlays
const overlay_shadow = document.getElementById("overlay-shadow");
const edit_server_overlay = document.getElementById("edit-server-overlay");

// Get other elements
const close_server_overlay_button = document.getElementById("close-edit-server-overlay-button");

// Server control buttons
const server_stop_btn = document.getElementById("stop-edit-server-overlay-button");
const server_start_btn = document.getElementById("start-edit-server-overlay-button");
const server_restart_btn = document.getElementById("restart-edit-server-overlay-button");
const server_delete_btn = document.getElementById("delete-edit-server-overlay-button");
const server_git_pull_btn = document.getElementById("git-pull-edit-server-overlay-button");

// Elements for creating new server
const new_server_btn = document.getElementById("new-server-button");
const new_server_overlay = document.getElementById("new-server-overlay");
const close_new_server_btn = document.getElementById("close-new-server-overlay-button");
const check_new_server_btn = document.getElementById("check-new-server-overlay-button");
const create_new_server_btn = document.getElementById("create-new-server-overlay-button");
const create_ecosystem_checkbox = document.getElementById("ecosystem-checkbox");
const port_input = document.getElementById("port-number-input");
const port_input_info = document.getElementById("port-number-input-info");
const root_folder_input = document.getElementById("root-folder-input");
const root_folder_input_info = document.getElementById("root-folder-input-info");
const server_file_location_input = document.getElementById("server-file-location-input");
const server_file_location_input_info = document.getElementById("server-file-location-input-info");
const eco_file_location_input = document.getElementById("ecosystem-file-location-input");
const create_ecosystem_div = document.getElementById("create-ecosystem-file-div");
const existing_ecosystem_div = document.getElementById("existing-ecosystem-file-div");
const load_ecosystem_file_btn = document.getElementById("load-ecosystem-file-btn");
const check_ecosystem_port_btn = document.getElementById("check-ecosystem-port-btn");
const eco_server_name = document.getElementById("ecosystem-server-name");
const eco_server_port = document.getElementById("ecosystem-server-port");
const new_port_input = document.getElementById("new-port-input");
const change_port_text = document.getElementById("change-port-text");
const change_port_button = document.getElementById("change-port-button");
const change_port_info_p = document.getElementById("change-port-info-text");
const create_ecosystem_checks = document.getElementById("create-ecosystem-checks");
const existing_ecosystem_checks = document.getElementById("existing-ecosystem-checks");
const new_server_feedback = document.getElementById("new-server-feedback");
const server_overlay_port_source = document.getElementById("server-overlay-port-source");
const git_pull_feedback = document.getElementById("git-pull-feedback");

// Variables
let current_server = undefined;
let current_server_id = undefined;
let ports_in_use = [];
let allow_create_server = false;
let edit_server_overlay_open = false;
let pulling_server_id = null;

const PORT_SOURCE_LABELS = {
    live: "Live",
    args: "Args",
    ecosystem: "Config",
    env: "Env",
};

// Main program  --------------------------------------------------------------------

function SetFeedbackMessage(element, message, level) {
    if (!element) {
        return;
    }

    element.classList.remove("success", "warning", "error");
    if (level) {
        element.classList.add(level);
    }
    element.textContent = message || "";
}

function RenderChecksList(container, checks) {
    if (!container) {
        return;
    }

    while (container.firstChild) {
        container.removeChild(container.firstChild);
    }

    if (!Array.isArray(checks) || checks.length === 0) {
        container.hidden = true;
        return;
    }

    for (let i = 0; i < checks.length; i += 1) {
        const item = checks[i];
        const li = document.createElement("li");
        const level = item.level || "pass";
        li.className = "pm2-check-item " + level;

        const badge = document.createElement("span");
        badge.className = "pm2-check-badge";
        if (level === "error") {
            badge.textContent = "ERR";
        } else if (level === "warn") {
            badge.textContent = "WARN";
        } else {
            badge.textContent = "OK";
        }

        const text = document.createElement("span");
        text.textContent = item.label ? item.label + ": " + item.message : item.message;

        li.appendChild(badge);
        li.appendChild(text);
        container.appendChild(li);
    }

    container.hidden = false;
}

// Function to create the server card
function CreateServerCard(name, port, status, pm_id) {
    const card = document.createElement("article");
    const title = document.createElement("h3");
    const port_elem = document.createElement("p");
    const status_div = document.createElement("div");
    const status_txt = document.createElement("p");
    const status_circle = document.createElement("div");
    const edit_btn = document.createElement("button");

    // Add classes
    card.classList.add("server-card");
    title.classList.add("pm2-card-name");
    port_elem.classList.add("pm2-card-port");
    status_div.classList.add("status");
    status_circle.classList.add("status-circle");
    edit_btn.classList.add("edit-server-button");
    edit_btn.type = "button";

    // Check the status of the server
    ChangeStatusIndicator(status_circle, status);

    // Add text
    title.textContent = name;
    port_elem.textContent = `Port: ${port}`;
    status_txt.textContent = "Status:";
    edit_btn.textContent = "Manage";

    // Add all the elements to the card
    card.appendChild(title);
    card.appendChild(port_elem);
    status_div.appendChild(status_txt);
    status_div.appendChild(status_circle);
    card.appendChild(status_div);
    card.appendChild(edit_btn);

    // Add the pm id to the card
    card.dataset.pm_id = pm_id;

    return card;
}

// Function to change the class of the colour state indicator
function ChangeStatusIndicator(element, status) {
    statuses.forEach((stateName) => {
        element.classList.remove(stateName);
    });
    element.classList.remove("offline");

    if (status === "stopped") {
        element.classList.add("offline");
    } else if (status === "online") {
        element.classList.add("online");
    } else if (status === "errored") {
        element.classList.add("errored");
    } else if (status === "launching") {
        element.classList.add("launching");
    } else if (status === "stopping") {
        element.classList.add("stopping");
    }
}

// Function to get data from the pm2 servers
async function GetPM2Data() {
    try {
        const response = await fetch("/api/get-pm2-data");
        if (!response.ok) {
            return;
        }
        pm2_servers = await response.json();

        // Remove all existing cards except the add card
        Array.from(pm2_cards_div.children).forEach((child) => {
            if (child !== add_server_card) {
                child.remove();
            }
        });

        const collectedPorts = new Set();
        pm2_servers.forEach((server) => {
            const card = CreateServerCard(
                server.name,
                server.port,
                server.status,
                server.pm_id
            );
            pm2_cards_div.appendChild(card);

            if (Array.isArray(server.ports)) {
                server.ports.forEach((p) => {
                    const num = Number(p);
                    if (Number.isInteger(num) && num > 0) {
                        collectedPorts.add(num);
                    }
                });
            } else {
                const num = Number(server.port);
                if (Number.isInteger(num) && num > 0) {
                    collectedPorts.add(num);
                }
            }
        });

        ports_in_use = Array.from(collectedPorts);
        GetManageButtons();
    } catch (error) {
        console.log(error);
    }
}

// Function to get the manage buttons for each pm2 server card
function GetManageButtons() {
    edit_server_buttons = Array.from(document.getElementsByClassName("edit-server-button"));
    edit_server_buttons.forEach((button) => {
        button.addEventListener("click", function (event) {
            OpenServerOverlay();
            GetCurrentServer(event);
            LoadServerOverlayData();
        });
    });
}

// Poll PM2 server data when on the PM2 section
setInterval(function () {
    if (current_page === "pm2") {
        GetPM2Data();
    }
}, 1000);

// Handle editing a server ----------------------------------------------------------

close_server_overlay_button.addEventListener("click", CloseServerOverlay);

function CloseServerOverlay() {
    overlay_shadow.classList.remove("appear");
    edit_server_overlay.classList.remove("appear");
    change_port_text.value = "";
    current_server = undefined;
    current_server_id = undefined;
    edit_server_overlay_open = false;
    SetFeedbackMessage(change_port_info_p, "", "");
    SetFeedbackMessage(git_pull_feedback, "", "");
    if (server_git_pull_btn) {
        server_git_pull_btn.hidden = true;
    }
    ToggleAreaScroll(false);
}

function OpenServerOverlay() {
    if (current_page !== "pm2") {
        return;
    }
    if (!overlay_shadow.classList.contains("appear")) {
        overlay_shadow.classList.add("appear");
    }
    if (!edit_server_overlay.classList.contains("appear")) {
        edit_server_overlay.classList.add("appear");
    }
    edit_server_overlay_open = true;
    ToggleAreaScroll(true);
}

function GetCurrentServer(event) {
    const card = event.target.closest(".server-card");
    if (!card) {
        return;
    }

    current_server_id = card.dataset.pm_id;
    current_server = GetCurrentServerData(current_server_id);
}

function GetCurrentServerData(pm2_id) {
    if (pm2_id === undefined || pm2_id === null) {
        return undefined;
    }
    return pm2_servers.find((server) => Number(server.pm_id) === Number(pm2_id));
}

async function LoadServerOverlayData() {
    if (current_server_id === undefined || current_server_id === null) {
        return;
    }

    const server_data = GetCurrentServerData(current_server_id);
    if (!server_data) {
        return;
    }
    current_server = server_data;

    const server_status = server_data.status;
    const server_name = server_data.name;
    const server_port = server_data.port;
    const server_cpu = server_data.cpu;
    const server_mem = FormatMemory(server_data.memory);
    const elapsedMs = Math.max(0, Date.now() - (server_data.uptime || Date.now()));
    const server_uptime = FormatUptime(elapsedMs);
    const uptime_str = `${server_uptime.days}D : ${server_uptime.hours}H : ${server_uptime.minutes}M : ${server_uptime.seconds}S`;

    const server_overlay_status = document.getElementById("server-overlay-status");
    const server_overlay_name = document.getElementById("server-overlay-name");
    const server_overlay_port = document.getElementById("server-overlay-port");
    const server_overlay_cpu = document.getElementById("server-overlay-cpu");
    const server_overlay_mem = document.getElementById("server-overlay-mem");
    const server_overlay_uptime = document.getElementById("server-overlay-uptime");

    server_overlay_name.textContent = server_name;
    server_overlay_port.textContent = `${server_port}`;
    server_overlay_status.textContent = `${server_status}`;
    server_overlay_cpu.textContent = `${server_cpu}%`;
    server_overlay_mem.textContent = `${server_mem}`;
    server_overlay_uptime.textContent = `${uptime_str}`;

    if (server_overlay_port_source) {
        const sourceKey = server_data.port_source || "none";
        const label = PORT_SOURCE_LABELS[sourceKey];
        server_overlay_port_source.className = "port-source-badge " + sourceKey;
        if (label) {
            server_overlay_port_source.textContent = label;
            server_overlay_port_source.hidden = false;
        } else {
            server_overlay_port_source.textContent = "";
            server_overlay_port_source.hidden = true;
        }
    }

    if (server_git_pull_btn) {
        server_git_pull_btn.hidden = !server_data.has_git;
        const isPullingThis = pulling_server_id === Number(server_data.pm_id);
        server_git_pull_btn.disabled = isPullingThis;
        server_git_pull_btn.textContent = isPullingThis ? "Pulling..." : "Git Pull";
    }
}

setInterval(function () {
    if (edit_server_overlay_open) {
        LoadServerOverlayData();
    }
}, 200);

server_stop_btn.addEventListener("click", () => SendServerCommand("stop"));

server_start_btn.addEventListener("click", () => {
    const server_data = GetCurrentServerData(current_server_id);
    if (!server_data) {
        return;
    }
    current_server = server_data;
    if (current_server.status !== "online") {
        SendServerCommand("restart");
    }
});

server_restart_btn.addEventListener("click", () => SendServerCommand("restart"));

server_delete_btn.addEventListener("click", async function () {
    await SendServerCommand("delete");
    CloseServerOverlay();
});

if (server_git_pull_btn) {
    server_git_pull_btn.addEventListener("click", async function () {
        const server_data = GetCurrentServerData(current_server_id);
        if (!server_data || !server_data.has_git || pulling_server_id !== null) {
            return;
        }

        const targetId = Number(server_data.pm_id);
        pulling_server_id = targetId;
        server_git_pull_btn.disabled = true;
        server_git_pull_btn.textContent = "Pulling...";
        SetFeedbackMessage(git_pull_feedback, "Running git pull...", "warning");

        try {
            const response = await fetch(`/api/process/${targetId}/git-pull`, {
                method: "POST",
            });
            let data = {};
            try {
                data = await response.json();
            } catch (_err) {}

            if (edit_server_overlay_open && Number(current_server_id) === targetId) {
                if (!response.ok) {
                    SetFeedbackMessage(git_pull_feedback, data.error || "Git pull failed.", "error");
                } else {
                    SetFeedbackMessage(git_pull_feedback, data.message || "Git pull complete.", "success");
                }
            }
        } catch (err) {
            console.log(err);
            if (edit_server_overlay_open && Number(current_server_id) === targetId) {
                SetFeedbackMessage(git_pull_feedback, "Error communicating with server", "error");
            }
        } finally {
            if (pulling_server_id === targetId) {
                pulling_server_id = null;
            }
            if (edit_server_overlay_open) {
                LoadServerOverlayData();
            }
        }
    });
}

change_port_button.addEventListener("click", async function () {
    const rawPort = change_port_text.value.trim();
    if (!ValidatePort(rawPort, [])) {
        SetFeedbackMessage(change_port_info_p, "Invalid port (must be 1001–65535)", "error");
        return;
    }

    const server_data = GetCurrentServerData(current_server_id);
    if (!server_data) {
        SetFeedbackMessage(change_port_info_p, "Not a valid server!", "error");
        return;
    }
    current_server = server_data;

    const port = Number(rawPort);
    const currentPorts = Array.isArray(current_server.ports) ? current_server.ports.map(Number) : [];
    if (currentPorts.includes(port)) {
        SetFeedbackMessage(change_port_info_p, `Server is already on port ${port}`, "error");
        return;
    }

    if (ValidatePort(rawPort, ports_in_use) === false) {
        SetFeedbackMessage(change_port_info_p, `Port ${port} is already in use`, "error");
        return;
    }

    change_port_button.disabled = true;
    SetFeedbackMessage(change_port_info_p, "Changing port and verifying...", "warning");

    try {
        const response = await fetch("/api/change-server-port", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                id: current_server.pm_id,
                root: current_server.name,
                port: port,
            }),
        });
        const data = await response.json();

        if (!response.ok) {
            SetFeedbackMessage(change_port_info_p, data.error || "Failed to change port", "error");
            return;
        }

        change_port_text.value = "";

        if (data.self_restart) {
            SetFeedbackMessage(
                change_port_info_p,
                data.message || `Dashboard port updated to ${port}. Reconnecting...`,
                "success"
            );
            return;
        }

        await GetPM2Data();
        LoadServerOverlayData();

        if (data.verified) {
            SetFeedbackMessage(
                change_port_info_p,
                `Verified! Listening on port ${port}`,
                "success"
            );
        } else {
            SetFeedbackMessage(
                change_port_info_p,
                data.warning || "Server restarted, port not yet verified",
                "warning"
            );
        }
    } catch (err) {
        console.log(err);
        SetFeedbackMessage(change_port_info_p, "Error communicating with server", "error");
    } finally {
        change_port_button.disabled = false;
    }
});

async function SendServerCommand(command) {
    if (current_server_id === undefined || current_server_id === null) {
        return;
    }
    try {
        const response = await fetch(`/api/process/${current_server_id}/${command}`, {
            method: "POST",
        });
        if (response.ok) {
            await GetPM2Data();
            LoadServerOverlayData();
        }
    } catch (error) {
        console.log(error);
    }
}

// Creating a new server ------------------------------------------------------------

function CheckEcosystemBox() {
    allow_create_server = false;
    SetFeedbackMessage(new_server_feedback, "", "");

    if (create_ecosystem_checkbox.checked === true) {
        create_ecosystem_div.style.display = "flex";
        existing_ecosystem_div.style.display = "none";
        check_new_server_btn.style.display = "flex";
    } else {
        create_ecosystem_div.style.display = "none";
        existing_ecosystem_div.style.display = "flex";
        check_new_server_btn.style.display = "none";
    }
}

create_ecosystem_checkbox.addEventListener("change", CheckEcosystemBox);

[port_input, root_folder_input, server_file_location_input, eco_file_location_input, new_port_input].forEach(
    function (inputEl) {
        if (inputEl) {
            inputEl.addEventListener("input", function () {
                allow_create_server = false;
                SetFeedbackMessage(new_server_feedback, "", "");
            });
        }
    }
);

// Check the inputted data before creating a server with a new ecosystem.config.js
check_new_server_btn.addEventListener("click", async function () {
    allow_create_server = false;
    SetFeedbackMessage(new_server_feedback, "", "");
    RenderChecksList(create_ecosystem_checks, []);

    const port = port_input.value.trim();
    const root_folder = root_folder_input.value.trim();
    const server_path = server_file_location_input.value.trim();

    const valid_port = ValidatePort(port, ports_in_use);
    if (!valid_port) {
        port_input_info.textContent = "Can't use port";
    } else {
        port_input_info.textContent = "Port is valid";
    }

    let valid_root = false;
    if (root_folder.length === 0) {
        root_folder_input_info.textContent = "Enter the server root folder";
    } else {
        root_folder_input_info.textContent = "";
        valid_root = true;
    }

    let valid_server = false;
    if (server_path.length === 0) {
        server_file_location_input_info.textContent = "Enter the server path";
    } else {
        server_file_location_input_info.textContent = "";
        valid_server = true;
    }

    if (!(valid_port && valid_root && valid_server)) {
        return;
    }

    try {
        const url =
            `/api/validate-server-dir?root=${encodeURIComponent(root_folder)}` +
            `&server_path=${encodeURIComponent(server_path)}` +
            `&port=${encodeURIComponent(port)}`;
        const response = await fetch(url);
        const data = await response.json();
        const message = data.message;

        RenderChecksList(create_ecosystem_checks, data.checks || []);

        if (message === "server file not found") {
            server_file_location_input_info.textContent = "File not found!";
            root_folder_input_info.textContent = "";
            return;
        }
        if (message === "root folder not found" || message === "root folder invalid") {
            root_folder_input_info.textContent = "Root folder not found!";
            server_file_location_input_info.textContent = "File not found!";
            return;
        }
        if (message === "ecosystem exists") {
            port_input_info.textContent = "";
            server_file_location_input_info.textContent = "";
            root_folder_input_info.textContent = "Ecosystem config already exists!";
            return;
        }

        if (data.can_create) {
            server_file_location_input_info.textContent = "Found file!";
            root_folder_input_info.textContent = "Found folder";
            allow_create_server = true;
            SetFeedbackMessage(new_server_feedback, "All checks passed. Ready to create server.", "success");
        } else {
            allow_create_server = false;
            SetFeedbackMessage(new_server_feedback, "Fix the highlighted errors before creating.", "error");
        }
    } catch (err) {
        console.log(err);
        SetFeedbackMessage(new_server_feedback, "Failed to validate server inputs", "error");
    }
});

async function InspectExistingEcosystemConfig() {
    allow_create_server = false;
    SetFeedbackMessage(new_server_feedback, "", "");
    RenderChecksList(existing_ecosystem_checks, []);

    const file_location = eco_file_location_input.value.trim();
    const override_port = new_port_input.value.trim();

    if (file_location.length < 1) {
        SetFeedbackMessage(new_server_feedback, "Enter the ecosystem file folder first.", "error");
        return;
    }

    try {
        let url = `/api/get-ecosystem-config-data?file_location=${encodeURIComponent(file_location)}`;
        if (override_port.length > 0) {
            url += `&override_port=${encodeURIComponent(override_port)}`;
        }

        const response = await fetch(url);
        const data = await response.json();

        RenderChecksList(existing_ecosystem_checks, data.checks || []);

        if (!response.ok) {
            eco_server_name.textContent = "Name: --";
            eco_server_port.textContent = "Port: --";
            SetFeedbackMessage(new_server_feedback, data.error || "Could not load ecosystem config.", "error");
            return;
        }

        eco_server_name.textContent = `Name: ${data.name}`;
        eco_server_port.textContent =
            override_port.length > 0 && data.effective_port
                ? `Port: ${data.port} -> ${data.effective_port}`
                : `Port: ${data.port}`;

        if (data.can_create) {
            allow_create_server = true;
            SetFeedbackMessage(new_server_feedback, "Checks passed. Ready to start server.", "success");
        } else {
            allow_create_server = false;
            SetFeedbackMessage(new_server_feedback, "Resolve the highlighted checks before creating.", "error");
        }
    } catch (err) {
        console.log("error:", err);
        SetFeedbackMessage(new_server_feedback, "Failed to inspect ecosystem config.", "error");
    }
}

load_ecosystem_file_btn.addEventListener("click", InspectExistingEcosystemConfig);
if (check_ecosystem_port_btn) {
    check_ecosystem_port_btn.addEventListener("click", InspectExistingEcosystemConfig);
}

// Create new server request
create_new_server_btn.addEventListener("click", async function () {
    if (create_ecosystem_checkbox.checked === true) {
        if (!allow_create_server) {
            SetFeedbackMessage(new_server_feedback, "Run Validate first and resolve any errors.", "error");
            return;
        }
        const port = Number(port_input.value.trim());
        const root_folder = root_folder_input.value.trim();
        const server_path = server_file_location_input.value.trim();
        await CreateNewServer(port, root_folder, server_path);
        return;
    }

    if (!allow_create_server) {
        SetFeedbackMessage(new_server_feedback, "Load and check the ecosystem file first.", "error");
        return;
    }

    const file_location = eco_file_location_input.value.trim();
    const override_raw = new_port_input.value.trim();

    if (override_raw.length > 0 && !ValidatePort(override_raw, ports_in_use)) {
        SetFeedbackMessage(
            new_server_feedback,
            "Override port is invalid or already in use.",
            "error"
        );
        return;
    }

    create_new_server_btn.disabled = true;
    SetFeedbackMessage(new_server_feedback, "Starting server and verifying port...", "warning");

    try {
        const payload = {
            root: file_location,
        };
        if (override_raw.length > 0) {
            payload.port = Number(override_raw);
        }

        const response = await fetch("/api/create-new-server", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        const data = await response.json();

        if (!response.ok) {
            SetFeedbackMessage(new_server_feedback, data.error || "Failed to start server", "error");
            return;
        }

        await GetPM2Data();

        if (data.verified) {
            allow_create_server = false;
            CloseNewServerOverlay();
        } else {
            allow_create_server = false;
            SetFeedbackMessage(
                new_server_feedback,
                data.warning || "Server started, but listening port could not be verified yet.",
                "warning"
            );
        }
    } catch (err) {
        console.log(err);
        SetFeedbackMessage(new_server_feedback, "Failed to communicate with server", "error");
    } finally {
        create_new_server_btn.disabled = false;
    }
});

new_server_btn.addEventListener("click", OpenNewServerOverlay);

async function CreateNewServer(port, root_folder, server_path) {
    create_new_server_btn.disabled = true;
    SetFeedbackMessage(
        new_server_feedback,
        "Creating ecosystem.config.js, syncing .env, and verifying port...",
        "warning"
    );

    try {
        const response = await fetch("/api/create-new-server-config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                root: root_folder,
                server_path: server_path,
                port: port,
            }),
        });
        const data = await response.json();

        if (!response.ok) {
            SetFeedbackMessage(new_server_feedback, data.error || "Failed to create server", "error");
            return;
        }

        await GetPM2Data();

        if (data.verified) {
            allow_create_server = false;
            CloseNewServerOverlay();
        } else {
            allow_create_server = false;
            SetFeedbackMessage(
                new_server_feedback,
                data.warning || "Server started, but listening port could not be verified yet.",
                "warning"
            );
        }
    } catch (err) {
        console.log(err);
        SetFeedbackMessage(new_server_feedback, "Failed to communicate with server", "error");
    } finally {
        create_new_server_btn.disabled = false;
    }
}

function OpenNewServerOverlay() {
    new_server_overlay.classList.add("appear");
    overlay_shadow.classList.add("appear");
    ToggleAreaScroll(true);
}

function CloseNewServerOverlay() {
    new_server_overlay.classList.remove("appear");
    overlay_shadow.classList.remove("appear");

    port_input.value = "";
    port_input_info.textContent = "Port Info";
    root_folder_input.value = "";
    root_folder_input_info.textContent = "Root Folder Info";
    server_file_location_input.value = "";
    server_file_location_input_info.textContent = "Server File Location Info";
    create_ecosystem_checkbox.checked = false;
    eco_file_location_input.value = "";
    eco_server_name.textContent = "Name: --";
    eco_server_port.textContent = "Port: --";
    new_port_input.value = "";
    RenderChecksList(create_ecosystem_checks, []);
    RenderChecksList(existing_ecosystem_checks, []);
    SetFeedbackMessage(new_server_feedback, "", "");
    allow_create_server = false;

    ToggleAreaScroll(false);
    CheckEcosystemBox();
}

close_new_server_btn.addEventListener("click", CloseNewServerOverlay);
