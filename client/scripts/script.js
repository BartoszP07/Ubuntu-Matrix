
// Get all elements 

// Get sections
let welcome_section = document.getElementById("welcome-section");
let pm2_section = document.getElementById("pm2-section");
let cloudflare_section = document.getElementById("cloudflare-section");
let ngrok_section = document.getElementById("ngrok-section");
let minecraft_section = document.getElementById("minecraft-section");
let storage_section = document.getElementById("storage-section");
let details_section = document.getElementById("details-section");
let helper_section = document.getElementById("helper-section");

// Get side buttons
let title_button = document.getElementById("title-button");
let pm2_server_button = document.getElementById("pm2-server-btn");
let cloudflare_button = document.getElementById("cloudflare-btn");
let ngrok_button = document.getElementById("ngrok-btn");
let minecraft_button = document.getElementById("minecraft-btn");
let storage_button = document.getElementById("storage-btn");
let details_button = document.getElementById("details-btn");
let helper_button = document.getElementById("helper-btn");

// Get elements which affect the side bar
let close_side_btn = document.getElementById("close-side-btn");
let side_bar = document.getElementById("side-bar");
let menu_btn = document.getElementById("menu-btn");

let current_page = "welcome";

// Hide all sections -- function removes repeated code and enforces all sections are hidden
function HideAllSections(){
    welcome_section.style.display = "none";
    pm2_section.style.display = "none";
    cloudflare_section.style.display = "none";
    ngrok_section.style.display = "none";
    minecraft_section.style.display = "none";
    storage_section.style.display = "none";
    details_section.style.display = "none";
    helper_section.style.display = "none";
    pm2_server_button.classList.remove("active");
    cloudflare_button.classList.remove("active");
    ngrok_button.classList.remove("active");
    minecraft_button.classList.remove("active");
    storage_button.classList.remove("active");
    details_button.classList.remove("active");
    helper_button.classList.remove("active");
    if (typeof OnDetailsPageHidden === "function") {
        OnDetailsPageHidden();
    }
    side_bar.classList.remove("appear");
    menu_btn.classList.remove("disappear");
}

// Function to show an element -- every section does use flex as display
function ShowSection(element){
    element.style.display = "flex";
}

// Show the main page
title_button.addEventListener("click", function(){
    HideAllSections();
    ShowSection(welcome_section);
    current_page = "welcome";
})

// Show the pm2 servers page
pm2_server_button.addEventListener("click", async function(){
    HideAllSections();
    ShowSection(pm2_section);
    current_page = "pm2";
    pm2_server_button.classList.add("active");
    await GetPM2Data();
})

// Show the cloudflare tunnels page
cloudflare_button.addEventListener("click", async function(){
    HideAllSections();
    ShowSection(cloudflare_section);
    current_page = "cloudflare";
    cloudflare_button.classList.add("active");
    if (typeof GetCloudflareTunnels === "function") {
        await GetCloudflareTunnels();
    }
})

// Show the temp tunnels page
ngrok_button.addEventListener("click", function(){ 
    HideAllSections();
    ShowSection(ngrok_section);
    current_page = "ngrok";
    ngrok_button.classList.add("active");
})

// Show the Minecraft servers page
minecraft_button.addEventListener("click", async function(){
    HideAllSections();
    ShowSection(minecraft_section);
    current_page = "minecraft";
    minecraft_button.classList.add("active");
    if (typeof GetMinecraftData === "function") {
        await GetMinecraftData();
    }
})

// Show the server storage page
storage_button.addEventListener("click", async function(){
    HideAllSections();
    ShowSection(storage_section);
    current_page = "storage";
    storage_button.classList.add("active");
    if (typeof InitStorageExplorer === "function") {
        await InitStorageExplorer();
    }
})

// Show the server details page
details_button.addEventListener("click", function(){
    HideAllSections();
    ShowSection(details_section);
    current_page = "details";
    details_button.classList.add("active");
    if (typeof OnDetailsPageShown === "function") {
        OnDetailsPageShown();
    }
})

// Show the helper page
helper_button.addEventListener("click", async function() {
    HideAllSections();
    ShowSection(helper_section);
    current_page = "helper";
    helper_button.classList.add("active");
    if (typeof LoadHelperModels === "function") {
        await LoadHelperModels();
    }
})

// Convert Bytes to MB or GB
function FormatMemory(bytes) {
    if (bytes === 0) return '0 MB';
    const mb = bytes / (1024 * 1024);
    if (mb > 1024) {
        return (mb / 1024).toFixed(2) + ' GB';
    }
    return mb.toFixed(0) + ' MB';
}

// Convert Milliseconds (D:H:M:S)
function FormatUptime(ms) {
    let seconds = Math.floor(ms / 1000);
    let minutes = Math.floor(seconds / 60);
    let hours = Math.floor(minutes / 60);
    let days = Math.floor(hours / 24);

    hours = hours % 24;
    minutes = minutes % 60;
    seconds = seconds % 60;

    return {
        days: days,
        hours: hours,
        minutes: minutes,
        seconds: seconds
    };
}

function ValidatePort(port, used_ports) {
    if (port === undefined || port === null) {
        return false;
    }

    const p = String(port).trim();
    if (!/^\d+$/.test(p)) {
        return false;
    }

    const num = Number(p);
    if (!Number.isInteger(num) || num < 1001 || num > 65535) {
        return false;
    }

    if (Array.isArray(used_ports) && used_ports.includes(num)) {
        return false;
    }

    return true;
}

// ONLY WORKS FOR MOBILE (MAX-WIDTH <= 768)

// Close the side bar
close_side_btn.addEventListener("click", function(){
    side_bar.classList.remove("appear");
    menu_btn.classList.remove("disappear");
});

// Open the side bar
menu_btn.addEventListener("click", function(){
    side_bar.classList.add("appear");
    menu_btn.classList.add("disappear");
})

// Stop scroll for main area for mobile
function ToggleAreaScroll(scroll=true){
    if (scroll){
        document.getElementById("main-area").classList.add("stop-scroll");
    }
    else{
        document.getElementById("main-area").classList.remove("stop-scroll");
    }
}

// Welcome quick-link tiles trigger their matching sidebar navigation button
document.querySelectorAll(".welcome-tile[data-nav-target]").forEach(function (tile) {
    tile.addEventListener("click", function () {
        const target_id = tile.getAttribute("data-nav-target");
        const target_button = document.getElementById(target_id);
        if (target_button) {
            target_button.click();
        }
    });
});

// Close any open modal overlay safely
function CloseAnyOpenOverlay() {
    const edit_server = document.getElementById("edit-server-overlay");
    const new_server = document.getElementById("new-server-overlay");
    const edit_tunnel = document.getElementById("edit-tunnel-overlay");
    const new_tunnel = document.getElementById("new-tunnel-overlay");
    const edit_ngrok = document.getElementById("edit-ngrok-overlay");
    const new_ngrok = document.getElementById("new-ngrok-overlay");

    if (typeof CloseServerOverlay === "function" && edit_server && edit_server.classList.contains("appear")) {
        CloseServerOverlay();
    }
    if (typeof CloseNewServerOverlay === "function" && new_server && new_server.classList.contains("appear")) {
        CloseNewServerOverlay();
    }
    if (typeof CloseTunnelOverlay === "function" && (
        (edit_tunnel && edit_tunnel.classList.contains("appear")) ||
        (new_tunnel && new_tunnel.classList.contains("appear"))
    )) {
        CloseTunnelOverlay();
    }
    if (typeof CloseNgrokOverlay === "function" && (
        (edit_ngrok && edit_ngrok.classList.contains("appear")) ||
        (new_ngrok && new_ngrok.classList.contains("appear"))
    )) {
        CloseNgrokOverlay();
    }

    const new_mc = document.getElementById("new-mc-overlay");
    const manage_mc = document.getElementById("manage-mc-overlay");
    const playit_logs = document.getElementById("playit-logs-overlay");

    if (typeof CloseNewMcOverlay === "function" && new_mc && new_mc.classList.contains("appear")) {
        CloseNewMcOverlay();
    }
    if (typeof CloseManageMcOverlay === "function" && manage_mc && manage_mc.classList.contains("appear")) {
        CloseManageMcOverlay();
    }
    if (typeof ClosePlayitLogsOverlay === "function" && playit_logs && playit_logs.classList.contains("appear")) {
        ClosePlayitLogsOverlay();
    }

    const model_picker = document.getElementById("model-picker-overlay");
    if (typeof CloseModelOverlay === "function" && model_picker && model_picker.classList.contains("appear")) {
        CloseModelOverlay();
    }
}

const backdrop_shadow = document.getElementById("overlay-shadow");
if (backdrop_shadow) {
    backdrop_shadow.addEventListener("click", function () {
        CloseAnyOpenOverlay();
    });
}

document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") {
        return;
    }

    if (backdrop_shadow && backdrop_shadow.classList.contains("appear")) {
        CloseAnyOpenOverlay();
        return;
    }

    if (side_bar && side_bar.classList.contains("appear")) {
        side_bar.classList.remove("appear");
        menu_btn.classList.remove("disappear");
    }
});
