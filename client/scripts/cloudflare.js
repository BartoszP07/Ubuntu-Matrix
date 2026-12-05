// DOM Elements
const cloudflare_cards_div = document.getElementById("cloudflare-cards");
const cloudflare_tunnel_overlay = document.getElementById("edit-tunnel-overlay");
const tunnel_delete_btn = document.getElementById("delete-edit-tunnel-overlay-button");
const tunnel_close_overlay_button = document.getElementById("close-edit-tunnel-overlay-button");
const cf_refresh_btn = document.getElementById("cf-refresh-btn");

const tunnel_overlay_name_text = document.getElementById("tunnel-overlay-name");
const tunnel_id_text = document.getElementById("tunnel-id-p");
const tunnel_cname_text = document.getElementById("tunnel-cname-p");
const tunnel_created_text = document.getElementById("tunnel-created-p");
const tunnel_status_text = document.getElementById("tunnel-status-p");
const tunnel_config_meta_text = document.getElementById("tunnel-config-meta-p");
const tunnel_active_at_text = document.getElementById("tunnel-active-at-p");
const tunnel_domains_div = document.getElementById("tunnel-domains-div");
const tunnel_domains_title = document.getElementById("tunnel-domains-title");
const tunnel_connections_div = document.getElementById("tunnel-connections-div");
const tunnel_connections_title = document.getElementById("tunnel-connections-title");

const cf_copy_id_btn = document.getElementById("cf-copy-id-btn");
const cf_modal_copy_cname_btn = document.getElementById("cf-modal-copy-cname-btn");
const cf_modal_manage_routes_btn = document.getElementById("cf-modal-manage-routes-btn");
const cf_modal_feedback = document.getElementById("cf-modal-feedback");
const cf_delete_tunnel_confirm = document.getElementById("cf-delete-tunnel-confirm");
const cf_confirm_delete_tunnel_btn = document.getElementById("cf-confirm-delete-tunnel-btn");
const cf_cancel_delete_tunnel_btn = document.getElementById("cf-cancel-delete-tunnel-btn");

const add_tunnel_card = document.getElementById("add-tunnel-card");
const new_tunnel_button = document.getElementById("new-tunnel-button");

const new_tunnel_overlay = document.getElementById("new-tunnel-overlay");
const close_new_tunnel_overlay_button = document.getElementById("close-new-tunnel-overlay-button");
const create_tunnel_button = document.getElementById("create-tunnel-button");
const tunnel_name_input = document.getElementById("tunnel-name-input");
const tunnel_port_input = document.getElementById("tunnel-port-input");
const tunnel_domain_input = document.getElementById("tunnel-domain-input");
const new_tunnel_feedback = document.getElementById("new-tunnel-feedback");

// Separate Tunnel Routes Workbench Elements
const cf_routes_section = document.getElementById("cf-routes-section");
const cf_routes_count = document.getElementById("cf-routes-count");
const cf_routes_meta = document.getElementById("cf-routes-meta");
const cf_route_tunnel_select = document.getElementById("cf-route-tunnel-select");
const cf_copy_cname_btn = document.getElementById("cf-copy-cname-btn");
const cf_open_add_route_btn = document.getElementById("cf-open-add-route-btn");
const cf_cname_display = document.getElementById("cf-cname-display");
const cf_route_filter_input = document.getElementById("cf-route-filter-input");
const cf_remote_config_banner = document.getElementById("cf-remote-config-banner");

const cf_route_form_panel = document.getElementById("cf-route-form-panel");
const cf_route_form_title = document.getElementById("cf-route-form-title");
const cf_route_hostname = document.getElementById("cf-route-hostname");
const cf_zones_datalist = document.getElementById("cf-zones-datalist");
const cf_route_path = document.getElementById("cf-route-path");
const cf_route_pm2_select = document.getElementById("cf-route-pm2-select");
const cf_route_service = document.getElementById("cf-route-service");
const cf_route_no_tls = document.getElementById("cf-route-no-tls");
const cf_route_cancel_btn = document.getElementById("cf-route-cancel-btn");
const cf_route_save_btn = document.getElementById("cf-route-save-btn");

const cf_route_feedback = document.getElementById("cf-route-feedback");
const cf_route_cname_hint = document.getElementById("cf-route-cname-hint");
const cf_route_cname_hint_text = document.getElementById("cf-route-cname-hint-text");
const cf_copy_dns_btn = document.getElementById("cf-copy-dns-btn");
const cf_routes_list = document.getElementById("cf-routes-list");

const cf_catchall_input = document.getElementById("cf-catchall-input");
const cf_catchall_save_btn = document.getElementById("cf-catchall-save-btn");
const cf_catchall_feedback = document.getElementById("cf-catchall-feedback");

// State
let tunnel_id = undefined;
let selected_routes_tunnel_id = undefined;
let editing_route_index = null;
let pending_delete_route_index = null;
let cloudflare_tunnels = [];
let cloudflare_zones = [];
let cf_pm2_cache = [];
let opened_overlay = false;
let is_refreshing_cloudflare = false;
let last_cname_hint_target = "";

// Event Listeners
tunnel_close_overlay_button.addEventListener("click", CloseTunnelOverlay);
close_new_tunnel_overlay_button.addEventListener("click", CloseTunnelOverlay);
new_tunnel_button.addEventListener("click", OpenNewTunnelOverlay);

if (cf_refresh_btn) {
    cf_refresh_btn.addEventListener("click", function () {
        GetCloudflareTunnels();
    });
}

if (cf_route_tunnel_select) {
    cf_route_tunnel_select.addEventListener("change", function () {
        selected_routes_tunnel_id = cf_route_tunnel_select.value || undefined;
        editing_route_index = null;
        pending_delete_route_index = null;
        CloseRouteForm();
        SetCfFeedback(cf_route_feedback, "", "");
        HideCnameHint();
        RenderCloudflareCards();
        RenderRoutesPanel();
    });
}

if (cf_route_filter_input) {
    cf_route_filter_input.addEventListener("input", function () {
        RenderRoutesPanel();
    });
}

if (cf_open_add_route_btn) {
    cf_open_add_route_btn.addEventListener("click", function () {
        if (!selected_routes_tunnel_id) {
            SetCfFeedback(cf_route_feedback, "Select a tunnel first.", "error");
            return;
        }
        OpenRouteForm(null);
    });
}

if (cf_route_cancel_btn) {
    cf_route_cancel_btn.addEventListener("click", function () {
        CloseRouteForm();
    });
}

if (cf_route_pm2_select) {
    cf_route_pm2_select.addEventListener("change", function () {
        const chosenPort = cf_route_pm2_select.value;
        if (chosenPort) {
            cf_route_service.value = `http://localhost:${chosenPort}`;
        }
    });
}

if (cf_route_save_btn) {
    cf_route_save_btn.addEventListener("click", async function () {
        await SaveRouteFromForm();
    });
}

if (cf_catchall_save_btn) {
    cf_catchall_save_btn.addEventListener("click", async function () {
        await SaveCatchAllFallback();
    });
}

if (cf_copy_cname_btn) {
    cf_copy_cname_btn.addEventListener("click", function () {
        const tunnel = GetTunnelById(selected_routes_tunnel_id);
        if (tunnel && tunnel.cname_target) {
            CopyTextToClipboard(tunnel.cname_target, cf_route_feedback, "Copied CNAME target");
        }
    });
}

if (cf_copy_dns_btn) {
    cf_copy_dns_btn.addEventListener("click", function () {
        if (last_cname_hint_target) {
            CopyTextToClipboard(last_cname_hint_target, cf_route_feedback, "Copied CNAME target");
        }
    });
}

if (cf_copy_id_btn) {
    cf_copy_id_btn.addEventListener("click", function () {
        const tunnel = GetTunnelById(tunnel_id);
        if (tunnel && tunnel.id) {
            CopyTextToClipboard(tunnel.id, cf_modal_feedback, "Copied Tunnel ID");
        }
    });
}

if (cf_modal_copy_cname_btn) {
    cf_modal_copy_cname_btn.addEventListener("click", function () {
        const tunnel = GetTunnelById(tunnel_id);
        if (tunnel && tunnel.cname_target) {
            CopyTextToClipboard(tunnel.cname_target, cf_modal_feedback, "Copied CNAME target");
        }
    });
}

if (cf_modal_manage_routes_btn) {
    cf_modal_manage_routes_btn.addEventListener("click", function () {
        const targetId = tunnel_id;
        CloseTunnelOverlay();
        if (targetId) {
            FocusTunnelRoutes(targetId);
        }
    });
}

// Helpers
function SetCfFeedback(element, message, level) {
    if (!element) {
        return;
    }
    element.classList.remove("success", "warning", "error");
    if (level) {
        element.classList.add(level);
    }
    element.textContent = message || "";
}

function HideCnameHint() {
    if (cf_route_cname_hint) {
        cf_route_cname_hint.hidden = true;
    }
    last_cname_hint_target = "";
}

function ShowCnameHint(cnameRecord) {
    if (!cf_route_cname_hint || !cf_route_cname_hint_text || !cnameRecord) {
        return;
    }
    last_cname_hint_target = cnameRecord.target || "";
    cf_route_cname_hint_text.textContent =
        `DNS CNAME not auto-synced (API token lacks DNS write scope). Ensure Cloudflare DNS has a Proxied CNAME: ${cnameRecord.name} -> ${cnameRecord.target}`;
    cf_route_cname_hint.hidden = false;
}

async function CopyTextToClipboard(text, feedbackEl, label) {
    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(text);
        } else {
            const temp = document.createElement("textarea");
            temp.value = text;
            temp.style.position = "fixed";
            temp.style.opacity = "0";
            document.body.appendChild(temp);
            temp.select();
            document.execCommand("copy");
            temp.remove();
        }
        SetCfFeedback(feedbackEl, `${label}: ${text}`, "success");
    } catch (_err) {
        SetCfFeedback(feedbackEl, `Could not copy automatically. Value: ${text}`, "warning");
    }
}

function GetTunnelById(id) {
    if (!id) {
        return undefined;
    }
    return cloudflare_tunnels.find(function (t) {
        return t.id === id;
    });
}

function FormatLegibleDate(isoString) {
    if (!isoString) {
        return "N/A";
    }
    const date = new Date(isoString);
    if (isNaN(date.getTime())) {
        return "N/A";
    }
    return date.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
    }).replace(" at ", ", ");
}

function UpdateTunnelStatus(status_div, status_data) {
    if (!status_div) {
        return;
    }
    const cleanClasses = ["online", "offline", "errored", "stopping", "launching"];
    for (let i = 0; i < cleanClasses.length; i += 1) {
        status_div.classList.remove(cleanClasses[i]);
    }

    const lower = String(status_data || "").toLowerCase();
    if (lower === "healthy") {
        status_div.classList.add("online");
    } else if (lower === "down") {
        status_div.classList.add("offline");
    } else if (lower === "inactive") {
        status_div.classList.add("errored");
    } else if (lower === "degraded") {
        status_div.classList.add("stopping");
    }
}

function SetLabeledDetail(element, label, value) {
    if (!element) {
        return;
    }
    while (element.firstChild) {
        element.removeChild(element.firstChild);
    }
    const b = document.createElement("b");
    b.textContent = label + ": ";
    element.appendChild(b);
    element.appendChild(document.createTextNode(value !== undefined && value !== null ? String(value) : "N/A"));
}

// Data Loading
async function FetchPm2CrossReference() {
    try {
        const res = await fetch("/api/get-pm2-data");
        if (!res.ok) {
            return;
        }
        const data = await res.json();
        if (Array.isArray(data)) {
            cf_pm2_cache = data;
            PopulatePm2QuickSelect();
        }
    } catch (_err) {
        // Non-fatal if PM2 list is temporarily unavailable.
    }
}

function PopulatePm2QuickSelect() {
    if (!cf_route_pm2_select) {
        return;
    }
    const previousValue = cf_route_pm2_select.value;
    while (cf_route_pm2_select.firstChild) {
        cf_route_pm2_select.removeChild(cf_route_pm2_select.firstChild);
    }

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Choose a PM2 server...";
    cf_route_pm2_select.appendChild(placeholder);

    for (let i = 0; i < cf_pm2_cache.length; i += 1) {
        const proc = cf_pm2_cache[i];
        const ports = Array.isArray(proc.ports) ? proc.ports : [];
        if (ports.length === 0) {
            continue;
        }
        const portNum = ports[0];
        const opt = document.createElement("option");
        opt.value = String(portNum);
        opt.textContent = `${proc.name} (:${portNum} · ${proc.status})`;
        cf_route_pm2_select.appendChild(opt);
    }

    if (previousValue) {
        cf_route_pm2_select.value = previousValue;
    }
}

function PopulateZonesDatalist() {
    if (!cf_zones_datalist) {
        return;
    }
    while (cf_zones_datalist.firstChild) {
        cf_zones_datalist.removeChild(cf_zones_datalist.firstChild);
    }

    for (let i = 0; i < cloudflare_zones.length; i += 1) {
        const zone = cloudflare_zones[i];
        if (!zone || !zone.name) {
            continue;
        }
        const optRoot = document.createElement("option");
        optRoot.value = zone.name;
        cf_zones_datalist.appendChild(optRoot);

        const optApp = document.createElement("option");
        optApp.value = "app." + zone.name;
        cf_zones_datalist.appendChild(optApp);
    }
}

function SyncTunnelSelector() {
    if (!cf_route_tunnel_select) {
        return;
    }
    while (cf_route_tunnel_select.firstChild) {
        cf_route_tunnel_select.removeChild(cf_route_tunnel_select.firstChild);
    }

    if (cloudflare_tunnels.length === 0) {
        selected_routes_tunnel_id = undefined;
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "No tunnels available";
        cf_route_tunnel_select.appendChild(opt);
        return;
    }

    const stillExists = cloudflare_tunnels.some(function (t) {
        return t.id === selected_routes_tunnel_id;
    });
    if (!stillExists) {
        selected_routes_tunnel_id = cloudflare_tunnels[0].id;
    }

    for (let i = 0; i < cloudflare_tunnels.length; i += 1) {
        const t = cloudflare_tunnels[i];
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = `${t.name} (${t.status})`;
        cf_route_tunnel_select.appendChild(opt);
    }

    cf_route_tunnel_select.value = selected_routes_tunnel_id;
}

async function GetCloudflareTunnels() {
    if (is_refreshing_cloudflare) {
        return;
    }
    is_refreshing_cloudflare = true;

    try {
        const [cfRes] = await Promise.all([
            fetch("/api/get-cloudflare-tunnels"),
            FetchPm2CrossReference(),
        ]);
        const data = await cfRes.json();

        if (!cfRes.ok || !Array.isArray(data.tunnels)) {
            SetCfFeedback(
                cf_route_feedback,
                (data && data.error) || "Failed to load Cloudflare tunnels",
                "error"
            );
            return;
        }

        cloudflare_tunnels = data.tunnels;
        cloudflare_zones = Array.isArray(data.zones) ? data.zones : [];

        SyncTunnelSelector();
        PopulateZonesDatalist();
        RenderCloudflareCards();
        RenderRoutesPanel();

        if (opened_overlay && tunnel_id) {
            LoadTunnelOverlayData(tunnel_id);
        }
    } catch (error) {
        console.log(error);
    } finally {
        is_refreshing_cloudflare = false;
    }
}

// Cards Rendering
function RenderCloudflareCards() {
    Array.from(cloudflare_cards_div.children).forEach(function (child) {
        if (child !== add_tunnel_card) {
            child.remove();
        }
    });

    for (let i = 0; i < cloudflare_tunnels.length; i += 1) {
        const card = CreateSingleCard(cloudflare_tunnels[i]);
        cloudflare_cards_div.appendChild(card);
    }
}

function CreateSingleCard(tunnel) {
    const article = document.createElement("article");
    article.classList.add("server-card", "cloudflare-card");
    if (tunnel.id === selected_routes_tunnel_id) {
        article.classList.add("is-selected");
    }
    article.dataset.tunnel_id = tunnel.id;

    const head = document.createElement("div");
    head.className = "cf-card-head";

    const name_h3 = document.createElement("h3");
    name_h3.classList.add("pm2-card-name");
    name_h3.textContent = tunnel.name;

    const status_div = document.createElement("div");
    status_div.classList.add("status");

    const status_circle = document.createElement("div");
    status_circle.classList.add("status-circle");
    UpdateTunnelStatus(status_circle, tunnel.status);

    const status_p = document.createElement("p");
    status_p.textContent = tunnel.status || "unknown";

    status_div.appendChild(status_circle);
    status_div.appendChild(status_p);
    head.appendChild(name_h3);
    head.appendChild(status_div);

    const metaGrid = document.createElement("div");
    metaGrid.className = "cf-card-meta-grid";

    const routeCount = tunnel.route_count !== undefined ? tunnel.route_count : (tunnel.routes ? tunnel.routes.length : 0);
    const connCount = tunnel.connection_count !== undefined ? tunnel.connection_count : 0;
    const colosText = Array.isArray(tunnel.colos) && tunnel.colos.length > 0 ? tunnel.colos.join(", ") : "None";
    const configVer = tunnel.config_version !== null && tunnel.config_version !== undefined ? "v" + tunnel.config_version : "--";

    const stats = [
        { label: "Routes", value: `${routeCount} public` },
        { label: "Connections", value: `${connCount} active` },
        { label: "Edge Colos", value: colosText },
        { label: "Config", value: configVer + (tunnel.remote_config ? " · Remote" : "") },
    ];

    for (let i = 0; i < stats.length; i += 1) {
        const stat = document.createElement("div");
        stat.className = "cf-card-stat";
        const lbl = document.createElement("span");
        lbl.className = "cf-card-stat-label";
        lbl.textContent = stats[i].label;
        const val = document.createElement("span");
        val.className = "cf-card-stat-value";
        val.textContent = stats[i].value;
        stat.appendChild(lbl);
        stat.appendChild(val);
        metaGrid.appendChild(stat);
    }

    const actions = document.createElement("div");
    actions.className = "cf-card-actions";

    const details_button = document.createElement("button");
    details_button.type = "button";
    details_button.className = "cf-btn cf-btn-secondary";
    details_button.textContent = "Details";
    details_button.addEventListener("click", function () {
        tunnel_id = tunnel.id;
        OpenTunnelOverlay();
    });

    const routes_button = document.createElement("button");
    routes_button.type = "button";
    routes_button.className = "cf-btn cf-btn-primary";
    routes_button.textContent = "Routes";
    routes_button.addEventListener("click", function () {
        FocusTunnelRoutes(tunnel.id);
    });

    actions.appendChild(details_button);
    actions.appendChild(routes_button);

    article.appendChild(head);
    article.appendChild(metaGrid);
    article.appendChild(actions);

    return article;
}

function FocusTunnelRoutes(targetTunnelId) {
    selected_routes_tunnel_id = targetTunnelId;
    if (cf_route_tunnel_select) {
        cf_route_tunnel_select.value = targetTunnelId;
    }
    editing_route_index = null;
    pending_delete_route_index = null;
    CloseRouteForm();
    RenderCloudflareCards();
    RenderRoutesPanel();
    if (cf_routes_section && typeof cf_routes_section.scrollIntoView === "function") {
        cf_routes_section.scrollIntoView({ behavior: "smooth", block: "start" });
    }
}

// Tunnel Details Modal
function OpenTunnelOverlay() {
    overlay_shadow.classList.add("appear");
    cloudflare_tunnel_overlay.classList.add("appear");
    opened_overlay = true;
    if (cf_delete_tunnel_confirm) {
        cf_delete_tunnel_confirm.hidden = true;
    }
    SetCfFeedback(cf_modal_feedback, "", "");
    ToggleAreaScroll(true);
    LoadTunnelOverlayData(tunnel_id);
}

function CloseTunnelOverlay() {
    overlay_shadow.classList.remove("appear");
    cloudflare_tunnel_overlay.classList.remove("appear");
    opened_overlay = false;
    if (cf_delete_tunnel_confirm) {
        cf_delete_tunnel_confirm.hidden = true;
    }
    SetCfFeedback(cf_modal_feedback, "", "");
    ToggleAreaScroll(false);
    CloseNewTunnelOverlay();
}

function LoadTunnelOverlayData(id) {
    if (!id || !opened_overlay) {
        return;
    }

    const tunnel = GetTunnelById(id);
    if (!tunnel) {
        return;
    }

    tunnel_overlay_name_text.textContent = tunnel.name;
    SetLabeledDetail(tunnel_id_text, "ID", tunnel.id);
    SetLabeledDetail(tunnel_cname_text, "CNAME", tunnel.cname_target);
    SetLabeledDetail(tunnel_status_text, "Status", tunnel.status);

    const verLabel = tunnel.config_version !== null && tunnel.config_version !== undefined ? "v" + tunnel.config_version : "N/A";
    const modeLabel = tunnel.remote_config === true ? "Remote" : tunnel.remote_config === false ? "Local" : "Unknown";
    SetLabeledDetail(tunnel_config_meta_text, "Config", `${modeLabel} · ${verLabel}`);
    SetLabeledDetail(tunnel_created_text, "Created", FormatLegibleDate(tunnel.created_at));
    SetLabeledDetail(tunnel_active_at_text, "Active Since", FormatLegibleDate(tunnel.conns_active_at));

    // Render public routes with per-route Visit Site links
    while (tunnel_domains_div.firstChild) {
        tunnel_domains_div.removeChild(tunnel_domains_div.firstChild);
    }

    const routes = Array.isArray(tunnel.routes) ? tunnel.routes : [];
    tunnel_domains_title.textContent = `Public Routes (${routes.length})`;

    if (routes.length === 0) {
        const empty = document.createElement("p");
        empty.className = "domain-text";
        empty.textContent = "No hostname routes configured.";
        tunnel_domains_div.appendChild(empty);
    } else {
        for (let i = 0; i < routes.length; i += 1) {
            tunnel_domains_div.appendChild(CreateModalRouteRow(routes[i]));
        }
    }

    // Render active edge connections
    if (tunnel_connections_div) {
        while (tunnel_connections_div.firstChild) {
            tunnel_connections_div.removeChild(tunnel_connections_div.firstChild);
        }

        const conns = Array.isArray(tunnel.connections) ? tunnel.connections : [];
        if (tunnel_connections_title) {
            tunnel_connections_title.textContent = `Edge Connections (${conns.length})`;
        }

        if (conns.length === 0) {
            const emptyConn = document.createElement("p");
            emptyConn.className = "domain-text";
            emptyConn.textContent = "No active edge connections.";
            tunnel_connections_div.appendChild(emptyConn);
        } else {
            for (let i = 0; i < conns.length; i += 1) {
                const c = conns[i];
                const item = document.createElement("div");
                item.className = "cf-connection-item";

                const left = document.createElement("span");
                const coloSpan = document.createElement("span");
                coloSpan.className = "cf-connection-colo";
                coloSpan.textContent = c.colo_name || "unknown";
                left.appendChild(coloSpan);
                left.appendChild(
                    document.createTextNode(
                        ` · v${c.client_version || "?"}` + (c.origin_ip ? ` · ${c.origin_ip}` : "")
                    )
                );

                const right = document.createElement("span");
                right.textContent = FormatLegibleDate(c.opened_at) + (c.is_pending_reconnect ? " (reconnecting)" : "");

                item.appendChild(left);
                item.appendChild(right);
                tunnel_connections_div.appendChild(item);
            }
        }
    }
}

function CreateModalRouteRow(route) {
    const row = document.createElement("div");
    row.className = "tunnel-domain-separator";

    const info = document.createElement("div");
    info.className = "cf-modal-route-info";

    const hostP = document.createElement("p");
    hostP.className = "domain-text";
    const hostBold = document.createElement("b");
    hostBold.textContent = route.hostname + (route.path || "");
    hostP.appendChild(hostBold);

    const svcP = document.createElement("p");
    svcP.className = "domain-text";
    svcP.textContent = route.service;

    info.appendChild(hostP);
    info.appendChild(svcP);
    row.appendChild(info);

    if (route.public_url) {
        const visitLink = document.createElement("a");
        visitLink.href = route.public_url;
        visitLink.target = "_blank";
        visitLink.rel = "noopener noreferrer";
        visitLink.className = "cf-btn cf-btn-primary cf-btn-sm";
        visitLink.textContent = "Visit Site";
        row.appendChild(visitLink);
    }

    return row;
}

// Separate Tunnel Routes Panel
function FindMatchingPm2Server(port) {
    if (!port) {
        return null;
    }
    const targetPort = Number(port);
    for (let i = 0; i < cf_pm2_cache.length; i += 1) {
        const proc = cf_pm2_cache[i];
        if (Array.isArray(proc.ports) && proc.ports.includes(targetPort)) {
            return proc;
        }
    }
    return null;
}

function RenderRoutesPanel() {
    if (!cf_routes_list) {
        return;
    }

    while (cf_routes_list.firstChild) {
        cf_routes_list.removeChild(cf_routes_list.firstChild);
    }

    const tunnel = GetTunnelById(selected_routes_tunnel_id);
    if (!tunnel) {
        if (cf_routes_count) {
            cf_routes_count.textContent = "0 routes";
        }
        if (cf_routes_meta) {
            cf_routes_meta.textContent = "Config --";
        }
        if (cf_cname_display) {
            cf_cname_display.textContent = "CNAME target: --";
        }
        if (cf_remote_config_banner) {
            cf_remote_config_banner.hidden = true;
        }
        const empty = document.createElement("div");
        empty.className = "cf-route-empty";
        empty.textContent = "No Cloudflare tunnel selected.";
        cf_routes_list.appendChild(empty);
        return;
    }

    const routes = Array.isArray(tunnel.routes) ? tunnel.routes : [];
    const filterTerm = cf_route_filter_input ? cf_route_filter_input.value.trim().toLowerCase() : "";

    if (cf_routes_count) {
        cf_routes_count.textContent = `${routes.length} ${routes.length === 1 ? "route" : "routes"}`;
    }
    if (cf_routes_meta) {
        const verStr = tunnel.config_version !== null && tunnel.config_version !== undefined ? "v" + tunnel.config_version : "v?";
        const updatedStr = tunnel.config_updated_at ? FormatLegibleDate(tunnel.config_updated_at) : "not synced";
        cf_routes_meta.textContent = `${verStr} · ${updatedStr}`;
    }
    if (cf_cname_display) {
        cf_cname_display.textContent = `CNAME target: ${tunnel.cname_target}`;
    }
    if (cf_remote_config_banner) {
        cf_remote_config_banner.hidden = tunnel.remote_config !== false;
    }

    if (cf_catchall_input && document.activeElement !== cf_catchall_input) {
        cf_catchall_input.value = (tunnel.catch_all && tunnel.catch_all.service) || "http_status:404";
    }

    const filteredRoutes = routes.filter(function (route) {
        if (!filterTerm) {
            return true;
        }
        const haystack = [
            route.hostname,
            route.path || "",
            route.service,
            route.port ? String(route.port) : "",
        ].join(" ").toLowerCase();
        return haystack.includes(filterTerm);
    });

    if (filteredRoutes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "cf-route-empty";
        empty.textContent = filterTerm
            ? "No routes match the current filter."
            : "No public hostname routes configured yet. Click Add Route to expose a local service.";
        cf_routes_list.appendChild(empty);
        return;
    }

    for (let i = 0; i < filteredRoutes.length; i += 1) {
        const route = filteredRoutes[i];
        cf_routes_list.appendChild(CreateWorkbenchRouteRow(route, routes.length, tunnel));
    }
}

function CreateWorkbenchRouteRow(route, totalCount, tunnel) {
    const row = document.createElement("div");
    row.className = "cf-route-row";

    const main = document.createElement("div");
    main.className = "cf-route-main";

    const idxBadge = document.createElement("span");
    idxBadge.className = "cf-route-index";
    idxBadge.textContent = "#" + (route.index + 1);

    const endpoints = document.createElement("div");
    endpoints.className = "cf-route-endpoints";

    const hostLine = document.createElement("div");
    hostLine.className = "cf-route-host-line";

    const hostText = document.createElement("span");
    hostText.className = "cf-route-hostname";
    hostText.textContent = route.hostname;
    hostLine.appendChild(hostText);

    if (route.path) {
        const pathBadge = document.createElement("span");
        pathBadge.className = "cf-route-path";
        pathBadge.textContent = route.path;
        hostLine.appendChild(pathBadge);
    }

    if (route.no_tls_verify) {
        const tlsBadge = document.createElement("span");
        tlsBadge.className = "cf-route-path";
        tlsBadge.textContent = "noTLSVerify";
        hostLine.appendChild(tlsBadge);
    }

    const serviceText = document.createElement("span");
    serviceText.className = "cf-route-service";
    serviceText.textContent = route.service;

    endpoints.appendChild(hostLine);
    endpoints.appendChild(serviceText);

    main.appendChild(idxBadge);
    main.appendChild(endpoints);

    const pm2Match = FindMatchingPm2Server(route.port);
    if (pm2Match) {
        const pm2Badge = document.createElement("span");
        pm2Badge.className = "cf-pm2-badge " + (pm2Match.status || "");
        pm2Badge.textContent = `${pm2Match.name} · ${pm2Match.status}`;
        main.appendChild(pm2Badge);
    } else if (route.port) {
        const portBadge = document.createElement("span");
        portBadge.className = "cf-pm2-badge";
        portBadge.textContent = `Port ${route.port}`;
        main.appendChild(portBadge);
    }

    const actions = document.createElement("div");
    actions.className = "cf-route-actions";

    if (route.public_url) {
        const visitLink = document.createElement("a");
        visitLink.href = route.public_url;
        visitLink.target = "_blank";
        visitLink.rel = "noopener noreferrer";
        visitLink.className = "cf-btn cf-btn-primary cf-btn-sm";
        visitLink.textContent = "Visit Site";
        actions.appendChild(visitLink);

        const copyUrlBtn = document.createElement("button");
        copyUrlBtn.type = "button";
        copyUrlBtn.className = "cf-btn cf-btn-secondary cf-btn-sm";
        copyUrlBtn.textContent = "Copy URL";
        copyUrlBtn.addEventListener("click", function () {
            CopyTextToClipboard(route.public_url, cf_route_feedback, "Copied URL");
        });
        actions.appendChild(copyUrlBtn);
    }

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "cf-btn cf-btn-secondary cf-btn-sm";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", function () {
        OpenRouteForm(route);
    });
    actions.appendChild(editBtn);

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "cf-btn cf-btn-secondary cf-btn-sm";
    upBtn.textContent = "Up";
    upBtn.title = "Move rule higher";
    upBtn.disabled = route.index <= 0;
    upBtn.addEventListener("click", async function () {
        await ReorderTunnelRoute(tunnel.id, route.index, route.index - 1);
    });
    actions.appendChild(upBtn);

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "cf-btn cf-btn-secondary cf-btn-sm";
    downBtn.textContent = "Down";
    downBtn.title = "Move rule lower";
    downBtn.disabled = route.index >= totalCount - 1;
    downBtn.addEventListener("click", async function () {
        await ReorderTunnelRoute(tunnel.id, route.index, route.index + 1);
    });
    actions.appendChild(downBtn);

    if (pending_delete_route_index === route.index) {
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "cf-btn cf-btn-danger cf-btn-sm";
        confirmBtn.textContent = "Confirm";
        confirmBtn.addEventListener("click", async function () {
            await DeleteTunnelRoute(tunnel.id, route.index);
        });

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "cf-btn cf-btn-secondary cf-btn-sm";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", function () {
            pending_delete_route_index = null;
            RenderRoutesPanel();
        });

        actions.appendChild(confirmBtn);
        actions.appendChild(cancelBtn);
    } else {
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "cf-btn cf-btn-danger cf-btn-sm";
        deleteBtn.textContent = "Delete";
        deleteBtn.addEventListener("click", function () {
            pending_delete_route_index = route.index;
            RenderRoutesPanel();
        });
        actions.appendChild(deleteBtn);
    }

    row.appendChild(main);
    row.appendChild(actions);
    return row;
}

function OpenRouteForm(routeToEdit) {
    if (!cf_route_form_panel) {
        return;
    }

    SetCfFeedback(cf_route_feedback, "", "");
    HideCnameHint();

    if (routeToEdit) {
        editing_route_index = routeToEdit.index;
        cf_route_form_title.textContent = `Edit Route #${routeToEdit.index + 1}`;
        cf_route_hostname.value = routeToEdit.hostname || "";
        cf_route_path.value = routeToEdit.path || "";
        cf_route_service.value = routeToEdit.service || "";
        cf_route_no_tls.checked = Boolean(routeToEdit.no_tls_verify);
        cf_route_save_btn.textContent = "Update Route";
    } else {
        editing_route_index = null;
        cf_route_form_title.textContent = "Add Public Route";
        cf_route_hostname.value = "";
        cf_route_path.value = "";
        cf_route_service.value = "";
        cf_route_no_tls.checked = false;
        cf_route_save_btn.textContent = "Add Route";
    }

    if (cf_route_pm2_select) {
        cf_route_pm2_select.value = "";
    }

    cf_route_form_panel.hidden = false;
    cf_route_hostname.focus();
}

function CloseRouteForm() {
    if (!cf_route_form_panel) {
        return;
    }
    editing_route_index = null;
    cf_route_form_panel.hidden = true;
    cf_route_hostname.value = "";
    cf_route_path.value = "";
    cf_route_service.value = "";
    cf_route_no_tls.checked = false;
    if (cf_route_pm2_select) {
        cf_route_pm2_select.value = "";
    }
}

async function SaveRouteFromForm() {
    if (!selected_routes_tunnel_id) {
        SetCfFeedback(cf_route_feedback, "Select a tunnel first.", "error");
        return;
    }

    const hostname = cf_route_hostname.value.trim();
    const pathVal = cf_route_path.value.trim();
    const service = cf_route_service.value.trim();
    const noTLSVerify = Boolean(cf_route_no_tls.checked);

    if (!hostname || !service) {
        SetCfFeedback(cf_route_feedback, "Hostname and local service/port are required.", "error");
        return;
    }

    cf_route_save_btn.disabled = true;
    SetCfFeedback(cf_route_feedback, "Saving route to Cloudflare...", "warning");
    HideCnameHint();

    try {
        const isEditing = editing_route_index !== null;
        const url = isEditing
            ? `/api/cloudflare/tunnels/${encodeURIComponent(selected_routes_tunnel_id)}/routes/${editing_route_index}`
            : `/api/cloudflare/tunnels/${encodeURIComponent(selected_routes_tunnel_id)}/routes`;

        const response = await fetch(url, {
            method: isEditing ? "PUT" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                hostname: hostname,
                path: pathVal,
                service: service,
                noTLSVerify: noTLSVerify,
            }),
        });
        const data = await response.json();

        if (!response.ok) {
            SetCfFeedback(cf_route_feedback, data.error || "Failed to save route", "error");
            return;
        }

        CloseRouteForm();
        await GetCloudflareTunnels();

        SetCfFeedback(
            cf_route_feedback,
            isEditing ? "Route updated on Cloudflare." : "Route added to Cloudflare.",
            "success"
        );

        if (data.dns_status === "manual_required" && data.cname_record) {
            ShowCnameHint(data.cname_record);
        }
    } catch (_err) {
        SetCfFeedback(cf_route_feedback, "Network error while saving route.", "error");
    } finally {
        cf_route_save_btn.disabled = false;
    }
}

async function DeleteTunnelRoute(targetTunnelId, routeIndex) {
    SetCfFeedback(cf_route_feedback, "Removing route...", "warning");
    try {
        const response = await fetch(
            `/api/cloudflare/tunnels/${encodeURIComponent(targetTunnelId)}/routes/${routeIndex}`,
            { method: "DELETE" }
        );
        const data = await response.json();

        if (!response.ok) {
            SetCfFeedback(cf_route_feedback, data.error || "Failed to delete route", "error");
            return;
        }

        pending_delete_route_index = null;
        if (editing_route_index === routeIndex) {
            CloseRouteForm();
        }
        await GetCloudflareTunnels();
        SetCfFeedback(cf_route_feedback, "Route deleted from tunnel.", "success");
    } catch (_err) {
        SetCfFeedback(cf_route_feedback, "Network error while deleting route.", "error");
    }
}

async function ReorderTunnelRoute(targetTunnelId, fromIndex, toIndex) {
    SetCfFeedback(cf_route_feedback, "Reordering routes...", "warning");
    try {
        const response = await fetch(
            `/api/cloudflare/tunnels/${encodeURIComponent(targetTunnelId)}/routes/reorder`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ from_index: fromIndex, to_index: toIndex }),
            }
        );
        const data = await response.json();

        if (!response.ok) {
            SetCfFeedback(cf_route_feedback, data.error || "Failed to reorder routes", "error");
            return;
        }

        pending_delete_route_index = null;
        await GetCloudflareTunnels();
        SetCfFeedback(cf_route_feedback, "Route order updated.", "success");
    } catch (_err) {
        SetCfFeedback(cf_route_feedback, "Network error while reordering routes.", "error");
    }
}

async function SaveCatchAllFallback() {
    if (!selected_routes_tunnel_id) {
        SetCfFeedback(cf_catchall_feedback, "Select a tunnel first.", "error");
        return;
    }

    const serviceVal = cf_catchall_input.value.trim();
    if (!serviceVal) {
        SetCfFeedback(cf_catchall_feedback, "Enter a fallback service (e.g. http_status:404).", "error");
        return;
    }

    cf_catchall_save_btn.disabled = true;
    SetCfFeedback(cf_catchall_feedback, "Saving fallback...", "warning");

    try {
        const response = await fetch(
            `/api/cloudflare/tunnels/${encodeURIComponent(selected_routes_tunnel_id)}/catch-all`,
            {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ service: serviceVal }),
            }
        );
        const data = await response.json();

        if (!response.ok) {
            SetCfFeedback(cf_catchall_feedback, data.error || "Failed to save fallback", "error");
            return;
        }

        await GetCloudflareTunnels();
        SetCfFeedback(cf_catchall_feedback, "Catch-all fallback updated.", "success");
    } catch (_err) {
        SetCfFeedback(cf_catchall_feedback, "Network error while saving fallback.", "error");
    } finally {
        cf_catchall_save_btn.disabled = false;
    }
}

// Create & Delete Tunnel Modals
function OpenNewTunnelOverlay() {
    new_tunnel_overlay.classList.add("appear");
    overlay_shadow.classList.add("appear");
    opened_overlay = true;
    SetCfFeedback(new_tunnel_feedback, "", "");
    ToggleAreaScroll(true);
}

function CloseNewTunnelOverlay() {
    new_tunnel_overlay.classList.remove("appear");
    tunnel_name_input.value = "";
    tunnel_port_input.value = "";
    tunnel_domain_input.value = "";
    SetCfFeedback(new_tunnel_feedback, "", "");
}

create_tunnel_button.addEventListener("click", async function () {
    await CreateNewTunnel();
});

async function CreateNewTunnel() {
    const tunnel_name = tunnel_name_input.value.trim();
    const tunnel_port = tunnel_port_input.value.trim();
    const tunnel_domain = tunnel_domain_input.value.trim();

    if (tunnel_name.length < 1) {
        SetCfFeedback(new_tunnel_feedback, "Enter a tunnel name.", "error");
        return;
    }
    if (!ValidatePort(tunnel_port, [])) {
        SetCfFeedback(new_tunnel_feedback, "Enter a valid local port (1001–65535).", "error");
        return;
    }
    if (tunnel_domain.length < 1) {
        SetCfFeedback(new_tunnel_feedback, "Enter a public domain.", "error");
        return;
    }

    create_tunnel_button.disabled = true;
    SetCfFeedback(new_tunnel_feedback, "Creating tunnel and applying ingress config...", "warning");

    try {
        const response = await fetch("/api/create-permanent-tunnel", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                tunnel_name: tunnel_name,
                local_port: tunnel_port,
                public_domain: tunnel_domain,
            }),
        });

        const data = await response.json();
        if (!response.ok || !data.success) {
            SetCfFeedback(new_tunnel_feedback, data.error || "Failed to create tunnel.", "error");
            return;
        }

        await GetCloudflareTunnels();
        if (data.tunnel_id) {
            selected_routes_tunnel_id = data.tunnel_id;
            SyncTunnelSelector();
            RenderCloudflareCards();
            RenderRoutesPanel();
        }

        CloseTunnelOverlay();

        if (data.dns_status === "manual_required" && data.cname_record) {
            ShowCnameHint(data.cname_record);
            SetCfFeedback(cf_route_feedback, `Created tunnel "${tunnel_name}".`, "success");
        }
    } catch (_err) {
        SetCfFeedback(new_tunnel_feedback, "Network error while creating tunnel.", "error");
    } finally {
        create_tunnel_button.disabled = false;
    }
}

tunnel_delete_btn.addEventListener("click", function () {
    if (!tunnel_id || !cf_delete_tunnel_confirm) {
        return;
    }
    cf_delete_tunnel_confirm.hidden = !cf_delete_tunnel_confirm.hidden;
});

if (cf_cancel_delete_tunnel_btn) {
    cf_cancel_delete_tunnel_btn.addEventListener("click", function () {
        if (cf_delete_tunnel_confirm) {
            cf_delete_tunnel_confirm.hidden = true;
        }
    });
}

if (cf_confirm_delete_tunnel_btn) {
    cf_confirm_delete_tunnel_btn.addEventListener("click", async function () {
        await DeleteTunnel();
    });
}

async function DeleteTunnel() {
    if (!tunnel_id) {
        return;
    }

    cf_confirm_delete_tunnel_btn.disabled = true;
    SetCfFeedback(cf_modal_feedback, "Deleting tunnel...", "warning");

    try {
        const response = await fetch("/api/delete-tunnel", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tunnel_id: tunnel_id }),
        });

        const data = await response.json();
        if (!response.ok) {
            SetCfFeedback(cf_modal_feedback, data.error || "Failed to delete tunnel", "error");
            return;
        }

        CloseTunnelOverlay();
        await GetCloudflareTunnels();
    } catch (_error) {
        SetCfFeedback(cf_modal_feedback, "Network error while deleting tunnel.", "error");
    } finally {
        cf_confirm_delete_tunnel_btn.disabled = false;
    }
}

// Gentle background refresh when viewing the Cloudflare section
setInterval(async function () {
    if (current_page === "cloudflare") {
        await GetCloudflareTunnels();
    }
}, 15000);
