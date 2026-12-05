const crypto = require("crypto");
const { spawn: defaultSpawn } = require("child_process");

const ALLOWED_SERVICE_PROTOCOLS = [
  "http://",
  "https://",
  "tcp://",
  "ssh://",
  "rdp://",
  "smb://",
  "unix:",
  "unix+tls:",
];

/**
 * Strips matching single or double quotes around a credential string.
 */
function cleanEnvToken(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim().replace(/^["']|["']$/g, "");
}

/**
 * Normalizes and validates a public hostname (supports subdomains and leading wildcard *.domain.tld).
 */
function normalizeHostname(raw) {
  if (typeof raw !== "string") {
    return { valid: false, hostname: "", error: "Hostname is required" };
  }

  let value = raw.trim().toLowerCase();
  if (!value) {
    return { valid: false, hostname: "", error: "Hostname is required" };
  }

  value = value.replace(/^https?:\/\//, "");
  const slashIndex = value.indexOf("/");
  if (slashIndex !== -1) {
    value = value.slice(0, slashIndex);
  }
  value = value.replace(/\.+$/, "");

  if (!value || value.length > 253 || /\s/.test(value)) {
    return { valid: false, hostname: "", error: "Enter a valid hostname (e.g. app.bartoszp.dev)" };
  }

  const hostWithoutWildcard = value.startsWith("*.") ? value.slice(2) : value;
  const labels = hostWithoutWildcard.split(".");
  if (labels.length < 2) {
    return { valid: false, hostname: "", error: "Hostname must include a domain and TLD (e.g. app.bartoszp.dev)" };
  }

  for (let i = 0; i < labels.length; i += 1) {
    const label = labels[i];
    if (!label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) {
      return { valid: false, hostname: "", error: "Hostname contains invalid characters" };
    }
  }

  return { valid: true, hostname: value, error: null };
}

/**
 * Normalizes an optional route path (ensuring leading slash when provided).
 */
function normalizeRoutePath(raw) {
  if (raw === undefined || raw === null) {
    return { valid: true, path: undefined, error: null };
  }

  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === "/") {
    return { valid: true, path: undefined, error: null };
  }

  if (/\s/.test(trimmed)) {
    return { valid: false, path: undefined, error: "Route path cannot contain spaces" };
  }

  const normalized = trimmed.startsWith("/") ? trimmed : "/" + trimmed;
  return { valid: true, path: normalized, error: null };
}

/**
 * Extracts a numeric port from an http(s)://host:port service target, or returns null.
 */
function extractPortFromService(service) {
  if (typeof service !== "string") {
    return null;
  }

  const trimmed = service.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (!parsed.port) {
      return null;
    }
    const portNum = Number(parsed.port);
    if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
      return portNum;
    }
    return null;
  } catch (_err) {
    return null;
  }
}

/**
 * Normalizes and validates an ingress target service (bare port or protocol URL).
 */
function normalizeServiceTarget(raw) {
  if (raw === undefined || raw === null) {
    return { valid: false, service: "", port: null, protocol: null, error: "Target service is required" };
  }

  const trimmed = String(raw).trim();
  if (!trimmed) {
    return { valid: false, service: "", port: null, protocol: null, error: "Target service is required" };
  }

  if (/^\d+$/.test(trimmed)) {
    const portNum = Number(trimmed);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return {
        valid: false,
        service: "",
        port: null,
        protocol: null,
        error: "Port must be between 1 and 65535",
      };
    }
    return {
      valid: true,
      service: "http://localhost:" + portNum,
      port: portNum,
      protocol: "http",
      error: null,
    };
  }

  if (trimmed === "hello_world") {
    return { valid: true, service: "hello_world", port: null, protocol: "hello_world", error: null };
  }

  if (/^http_status:\d{3}$/.test(trimmed)) {
    return { valid: true, service: trimmed, port: null, protocol: "http_status", error: null };
  }

  const lower = trimmed.toLowerCase();
  const hasAllowedPrefix = ALLOWED_SERVICE_PROTOCOLS.some(function (prefix) {
    return lower.startsWith(prefix);
  });

  if (!hasAllowedPrefix) {
    return {
      valid: false,
      service: "",
      port: null,
      protocol: null,
      error: "Service must be a port (e.g. 3004) or URL (e.g. http://localhost:3004)",
    };
  }

  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname) {
        return { valid: false, service: "", port: null, protocol: null, error: "Service URL is missing a host" };
      }
      const cleanService = parsed.pathname === "/" && !parsed.search && !parsed.hash
        ? parsed.origin
        : trimmed;
      const protocol = parsed.protocol.replace(":", "");
      return {
        valid: true,
        service: cleanService,
        port: extractPortFromService(cleanService),
        protocol: protocol,
        error: null,
      };
    } catch (_err) {
      return { valid: false, service: "", port: null, protocol: null, error: "Invalid service URL" };
    }
  }

  const colonIdx = lower.indexOf(":");
  const proto = colonIdx !== -1 ? lower.slice(0, colonIdx) : lower;
  return {
    valid: true,
    service: trimmed,
    port: null,
    protocol: proto,
    error: null,
  };
}

/**
 * Builds a clickable HTTPS Visit Site URL for web routes (returns null for wildcards or non-HTTP targets).
 */
function buildPublicUrl(hostname, routePath, service) {
  if (!hostname || typeof hostname !== "string" || hostname.startsWith("*.")) {
    return null;
  }

  if (typeof service === "string") {
    const lower = service.trim().toLowerCase();
    if (
      lower.startsWith("tcp://") ||
      lower.startsWith("ssh://") ||
      lower.startsWith("rdp://") ||
      lower.startsWith("smb://") ||
      lower.startsWith("http_status:")
    ) {
      return null;
    }
  }

  let cleanPath = "";
  if (typeof routePath === "string" && routePath.trim() && routePath.trim() !== "/") {
    const rawPath = routePath.trim();
    cleanPath = rawPath.startsWith("/") ? rawPath : "/" + rawPath;
  }

  return "https://" + hostname + cleanPath;
}

/**
 * Splits Cloudflare's ingress array into hostname routes and the trailing catch-all rule.
 */
function splitIngressRules(ingress) {
  const routes = [];
  let catchAll = { service: "http_status:404" };

  if (!Array.isArray(ingress)) {
    return { routes: routes, catchAll: catchAll };
  }

  for (let i = 0; i < ingress.length; i += 1) {
    const rule = ingress[i];
    if (!rule || typeof rule !== "object") {
      continue;
    }

    if (rule.hostname && String(rule.hostname).trim() !== "") {
      routes.push(Object.assign({}, rule));
    } else {
      catchAll = Object.assign({}, rule);
    }
  }

  if (!catchAll.service) {
    catchAll.service = "http_status:404";
  }

  return { routes: routes, catchAll: catchAll };
}

/**
 * Reassembles ingress rules ensuring the catch-all rule is always placed last.
 */
function buildIngressPayload(routes, catchAll) {
  const cleaned = [];

  if (Array.isArray(routes)) {
    for (let i = 0; i < routes.length; i += 1) {
      const rule = routes[i];
      if (!rule || !rule.hostname || !rule.service) {
        continue;
      }

      const nextRule = {
        hostname: rule.hostname,
        service: rule.service,
      };
      if (rule.path) {
        nextRule.path = rule.path;
      }
      if (rule.originRequest && typeof rule.originRequest === "object") {
        nextRule.originRequest = Object.assign({}, rule.originRequest);
      }
      cleaned.push(nextRule);
    }
  }

  const trailing = catchAll && catchAll.service
    ? Object.assign({}, catchAll)
    : { service: "http_status:404" };
  delete trailing.hostname;
  delete trailing.path;
  cleaned.push(trailing);

  return cleaned;
}

/**
 * Formats an array of raw ingress routes into enriched UI/API route objects.
 */
function formatRoutesList(rawRoutes) {
  return rawRoutes.map(function (rule, idx) {
    const originReq = rule.originRequest && typeof rule.originRequest === "object"
      ? rule.originRequest
      : {};

    return {
      index: idx,
      hostname: rule.hostname,
      path: rule.path || "",
      service: rule.service,
      port: extractPortFromService(rule.service),
      public_url: buildPublicUrl(rule.hostname, rule.path, rule.service),
      no_tls_verify: Boolean(originReq.noTLSVerify),
      originRequest: originReq,
    };
  });
}

/**
 * Combines a Cloudflare tunnel record with its remote configuration into a clean summary object.
 */
function summarizeTunnel(tunnel, configResult) {
  const t = tunnel || {};
  const rawConnections = Array.isArray(t.connections) ? t.connections : [];
  const colosSet = new Set();
  const versionsSet = new Set();

  const connections = rawConnections.map(function (conn) {
    const colo = conn.colo_name || conn.colo || "";
    const version = conn.client_version || conn.version || "";
    if (colo) {
      colosSet.add(colo);
    }
    if (version) {
      versionsSet.add(version);
    }

    return {
      id: conn.id || null,
      colo_name: colo,
      client_version: version,
      origin_ip: conn.origin_ip || null,
      opened_at: conn.opened_at || null,
      is_pending_reconnect: Boolean(conn.is_pending_reconnect),
    };
  });

  const ingress = configResult && configResult.config && Array.isArray(configResult.config.ingress)
    ? configResult.config.ingress
    : [];
  const split = splitIngressRules(ingress);
  const formattedRoutes = formatRoutesList(split.routes);

  return {
    id: t.id,
    name: t.name,
    status: t.status || "unknown",
    created_at: t.created_at || null,
    conns_active_at: t.conns_active_at || null,
    conns_inactive_at: t.conns_inactive_at || null,
    remote_config: t.remote_config !== undefined ? Boolean(t.remote_config) : null,
    tun_type: t.tun_type || "cfd_tunnel",
    cname_target: t.id ? t.id + ".cfargotunnel.com" : "",
    connections: connections,
    connection_count: connections.length,
    colos: Array.from(colosSet).sort(),
    client_versions: Array.from(versionsSet).sort(),
    config_version: configResult && configResult.version !== undefined ? configResult.version : null,
    config_updated_at: configResult && configResult.created_at ? configResult.created_at : null,
    routes: formattedRoutes,
    route_count: formattedRoutes.length,
    catch_all: split.catchAll,
  };
}

/**
 * Extracts a human-readable error message from a Cloudflare API v4 JSON payload.
 */
function extractCloudflareError(data, fallbackText) {
  if (data && Array.isArray(data.errors) && data.errors.length > 0) {
    return data.errors
      .map(function (item) {
        return item && item.message ? item.message : String(item);
      })
      .join("; ");
  }
  return fallbackText || "Cloudflare API request failed";
}

/**
 * Creates a Cloudflare Tunnels & Ingress Routes manager.
 */
function createCloudflareManager(deps) {
  const cfg = deps || {};
  const fetchFn = cfg.fetch || global.fetch;
  const spawnFn = cfg.spawn || defaultSpawn;
  const activeTunnels = cfg.activeTunnels || new Map();

  function getCredentials() {
    if (typeof cfg.getCredentials === "function") {
      const custom = cfg.getCredentials() || {};
      return {
        accountId: cleanEnvToken(custom.accountId || ""),
        apiToken: cleanEnvToken(custom.apiToken || ""),
      };
    }

    return {
      accountId: cleanEnvToken(process.env.CF_ACCOUNT_ID || ""),
      apiToken: cleanEnvToken(process.env.CF_API_TOKEN || ""),
    };
  }

  async function cfRequest(apiPath, options) {
    const creds = getCredentials();
    if (!creds.accountId || !creds.apiToken) {
      return {
        ok: false,
        status: 500,
        data: null,
        error: "Missing CF_ACCOUNT_ID or CF_API_TOKEN environment variable",
      };
    }

    const opts = options || {};
    const fetchOpts = {
      method: opts.method || "GET",
      headers: {
        Authorization: "Bearer " + creds.apiToken,
        "Content-Type": "application/json",
      },
    };

    if (opts.body !== undefined) {
      fetchOpts.body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    }

    try {
      const response = await fetchFn("https://api.cloudflare.com/client/v4" + apiPath, fetchOpts);
      let data = null;
      try {
        data = await response.json();
      } catch (_parseErr) {
        data = null;
      }

      const succeeded = response.ok && (!data || data.success !== false);
      if (!succeeded) {
        return {
          ok: false,
          status: response.status || 500,
          data: data,
          error: extractCloudflareError(data, "Cloudflare API returned HTTP " + response.status),
        };
      }

      return {
        ok: true,
        status: response.status || 200,
        data: data,
        error: null,
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        data: null,
        error: "Failed to reach Cloudflare API: " + err.message,
      };
    }
  }

  async function listZonesSafe() {
    const res = await cfRequest("/zones?per_page=50", { method: "GET" });
    if (!res.ok || !res.data || !Array.isArray(res.data.result)) {
      return [];
    }

    return res.data.result.map(function (zone) {
      return {
        id: zone.id,
        name: zone.name,
        status: zone.status,
      };
    });
  }

  async function trySyncDnsCname(hostname, tunnelId) {
    const cnameTarget = tunnelId + ".cfargotunnel.com";
    const cnameRecord = {
      type: "CNAME",
      name: hostname,
      target: cnameTarget,
      proxied: true,
    };

    if (!hostname || hostname.startsWith("*.")) {
      return { status: "manual_required", cname_record: cnameRecord };
    }

    const zones = await listZonesSafe();
    let matchedZone = null;

    for (let i = 0; i < zones.length; i += 1) {
      const zone = zones[i];
      if (!zone.name) {
        continue;
      }
      const lowerZone = zone.name.toLowerCase();
      if (hostname === lowerZone || hostname.endsWith("." + lowerZone)) {
        if (!matchedZone || lowerZone.length > matchedZone.name.length) {
          matchedZone = zone;
        }
      }
    }

    if (!matchedZone) {
      return { status: "manual_required", cname_record: cnameRecord };
    }

    const listDns = await cfRequest(
      "/zones/" + matchedZone.id + "/dns_records?type=CNAME&name=" + encodeURIComponent(hostname),
      { method: "GET" }
    );

    if (!listDns.ok || !listDns.data || !Array.isArray(listDns.data.result)) {
      return { status: "manual_required", cname_record: cnameRecord };
    }

    const existing = listDns.data.result[0];
    const payload = {
      type: "CNAME",
      name: hostname,
      content: cnameTarget,
      proxied: true,
      ttl: 1,
    };

    const writeDns = existing
      ? await cfRequest("/zones/" + matchedZone.id + "/dns_records/" + existing.id, {
          method: "PUT",
          body: payload,
        })
      : await cfRequest("/zones/" + matchedZone.id + "/dns_records", {
          method: "POST",
          body: payload,
        });

    if (!writeDns.ok) {
      return { status: "manual_required", cname_record: cnameRecord };
    }

    return { status: "synced", cname_record: cnameRecord };
  }

  async function fetchRawTunnelConfig(tunnelId) {
    const creds = getCredentials();
    if (!creds.accountId) {
      return { ok: false, statusCode: 500, error: "Missing CF_ACCOUNT_ID environment variable" };
    }

    const res = await cfRequest(
      "/accounts/" + creds.accountId + "/cfd_tunnel/" + encodeURIComponent(tunnelId) + "/configurations",
      { method: "GET" }
    );

    if (!res.ok) {
      return {
        ok: false,
        statusCode: res.status >= 400 && res.status < 500 ? res.status : 502,
        error: res.error,
        details: res.data && res.data.errors ? res.data.errors : undefined,
      };
    }

    const result = (res.data && res.data.result) || {};
    const fullConfig = result.config && typeof result.config === "object"
      ? Object.assign({}, result.config)
      : {};
    const split = splitIngressRules(fullConfig.ingress);

    return {
      ok: true,
      statusCode: 200,
      result: result,
      fullConfig: fullConfig,
      routes: split.routes,
      catchAll: split.catchAll,
    };
  }

  async function putTunnelConfig(tunnelId, fullConfig, routes, catchAll) {
    const creds = getCredentials();
    const nextConfig = Object.assign({}, fullConfig, {
      ingress: buildIngressPayload(routes, catchAll),
    });

    const res = await cfRequest(
      "/accounts/" + creds.accountId + "/cfd_tunnel/" + encodeURIComponent(tunnelId) + "/configurations",
      {
        method: "PUT",
        body: { config: nextConfig },
      }
    );

    if (!res.ok) {
      return {
        ok: false,
        statusCode: res.status >= 400 && res.status < 500 ? res.status : 502,
        error: res.error,
      };
    }

    const result = (res.data && res.data.result) || {};
    const updatedIngress = result.config && Array.isArray(result.config.ingress)
      ? result.config.ingress
      : nextConfig.ingress;
    const split = splitIngressRules(updatedIngress);

    return {
      ok: true,
      statusCode: 200,
      version: result.version !== undefined ? result.version : null,
      updated_at: result.created_at || null,
      routes: formatRoutesList(split.routes),
      catch_all: split.catchAll,
    };
  }

  async function listTunnels() {
    const creds = getCredentials();
    if (!creds.accountId) {
      return { statusCode: 500, error: "Missing CF_ACCOUNT_ID environment variable" };
    }

    const tunnelsRes = await cfRequest(
      "/accounts/" + creds.accountId + "/cfd_tunnel?is_deleted=false",
      { method: "GET" }
    );

    if (!tunnelsRes.ok) {
      return {
        statusCode: tunnelsRes.status >= 400 && tunnelsRes.status < 500 ? 400 : 502,
        error: tunnelsRes.data && tunnelsRes.data.errors ? tunnelsRes.data.errors : tunnelsRes.error,
      };
    }

    const rawTunnels = (tunnelsRes.data && Array.isArray(tunnelsRes.data.result))
      ? tunnelsRes.data.result
      : [];

    const zonesPromise = listZonesSafe();
    const configPromises = rawTunnels.map(function (tunnel) {
      return cfRequest(
        "/accounts/" + creds.accountId + "/cfd_tunnel/" + encodeURIComponent(tunnel.id) + "/configurations",
        { method: "GET" }
      ).then(function (cfgRes) {
        return cfgRes.ok && cfgRes.data ? cfgRes.data.result : null;
      });
    });

    const settledConfigs = await Promise.all(configPromises);
    const zones = await zonesPromise;

    const summarized = rawTunnels.map(function (tunnel, idx) {
      return summarizeTunnel(tunnel, settledConfigs[idx]);
    });

    return {
      statusCode: 200,
      tunnels: summarized,
      zones: zones,
    };
  }

  async function getTunnelConfig(tunnelId) {
    if (!tunnelId || !String(tunnelId).trim()) {
      return { statusCode: 400, error: "Missing tunnel_id parameter" };
    }

    const fetched = await fetchRawTunnelConfig(String(tunnelId).trim());
    if (!fetched.ok) {
      return {
        statusCode: fetched.statusCode,
        error: fetched.details || fetched.error,
      };
    }

    return {
      statusCode: 200,
      config: fetched.result,
      routes: formatRoutesList(fetched.routes),
      catch_all: fetched.catchAll,
      version: fetched.result.version !== undefined ? fetched.result.version : null,
      updated_at: fetched.result.created_at || null,
    };
  }

  function hasDuplicateRoute(routes, hostname, routePath, ignoreIndex) {
    const targetPath = routePath || "";
    for (let i = 0; i < routes.length; i += 1) {
      if (ignoreIndex !== undefined && i === ignoreIndex) {
        continue;
      }
      const existing = routes[i];
      const existingHost = String(existing.hostname || "").toLowerCase();
      const existingPath = existing.path || "";
      if (existingHost === hostname && existingPath === targetPath) {
        return true;
      }
    }
    return false;
  }

  async function addRoute(tunnelId, payload) {
    if (!tunnelId || !String(tunnelId).trim()) {
      return { statusCode: 400, ok: false, error: "Missing tunnel id" };
    }

    const body = payload || {};
    const hostCheck = normalizeHostname(body.hostname);
    if (!hostCheck.valid) {
      return { statusCode: 400, ok: false, error: hostCheck.error };
    }

    const pathCheck = normalizeRoutePath(body.path);
    if (!pathCheck.valid) {
      return { statusCode: 400, ok: false, error: pathCheck.error };
    }

    const serviceCheck = normalizeServiceTarget(body.service);
    if (!serviceCheck.valid) {
      return { statusCode: 400, ok: false, error: serviceCheck.error };
    }

    const fetched = await fetchRawTunnelConfig(String(tunnelId).trim());
    if (!fetched.ok) {
      return { statusCode: fetched.statusCode, ok: false, error: fetched.error };
    }

    if (hasDuplicateRoute(fetched.routes, hostCheck.hostname, pathCheck.path)) {
      return {
        statusCode: 409,
        ok: false,
        error:
          "Route for " +
          hostCheck.hostname +
          (pathCheck.path || "") +
          " already exists on this tunnel",
      };
    }

    const newRule = {
      hostname: hostCheck.hostname,
      service: serviceCheck.service,
    };
    if (pathCheck.path) {
      newRule.path = pathCheck.path;
    }
    if (body.noTLSVerify) {
      newRule.originRequest = { noTLSVerify: true };
    }

    const nextRoutes = fetched.routes.concat([newRule]);
    const putRes = await putTunnelConfig(tunnelId, fetched.fullConfig, nextRoutes, fetched.catchAll);
    if (!putRes.ok) {
      return { statusCode: putRes.statusCode, ok: false, error: putRes.error };
    }

    const dns = await trySyncDnsCname(hostCheck.hostname, tunnelId);
    return {
      statusCode: 200,
      ok: true,
      route: putRes.routes[putRes.routes.length - 1],
      routes: putRes.routes,
      catch_all: putRes.catch_all,
      version: putRes.version,
      updated_at: putRes.updated_at,
      dns_status: dns.status,
      cname_record: dns.cname_record,
    };
  }

  async function updateRoute(tunnelId, rawIndex, payload) {
    if (!tunnelId || !String(tunnelId).trim()) {
      return { statusCode: 400, ok: false, error: "Missing tunnel id" };
    }

    const idxStr = String(rawIndex === undefined || rawIndex === null ? "" : rawIndex).trim();
    if (!/^\d+$/.test(idxStr)) {
      return { statusCode: 400, ok: false, error: "Invalid route index" };
    }
    const routeIndex = Number(idxStr);

    const body = payload || {};
    const hostCheck = normalizeHostname(body.hostname);
    if (!hostCheck.valid) {
      return { statusCode: 400, ok: false, error: hostCheck.error };
    }

    const pathCheck = normalizeRoutePath(body.path);
    if (!pathCheck.valid) {
      return { statusCode: 400, ok: false, error: pathCheck.error };
    }

    const serviceCheck = normalizeServiceTarget(body.service);
    if (!serviceCheck.valid) {
      return { statusCode: 400, ok: false, error: serviceCheck.error };
    }

    const fetched = await fetchRawTunnelConfig(String(tunnelId).trim());
    if (!fetched.ok) {
      return { statusCode: fetched.statusCode, ok: false, error: fetched.error };
    }

    if (routeIndex < 0 || routeIndex >= fetched.routes.length) {
      return { statusCode: 404, ok: false, error: "Route index not found" };
    }

    if (hasDuplicateRoute(fetched.routes, hostCheck.hostname, pathCheck.path, routeIndex)) {
      return {
        statusCode: 409,
        ok: false,
        error:
          "Another route for " +
          hostCheck.hostname +
          (pathCheck.path || "") +
          " already exists on this tunnel",
      };
    }

    const existingRule = fetched.routes[routeIndex];
    const nextOriginRequest = existingRule.originRequest && typeof existingRule.originRequest === "object"
      ? Object.assign({}, existingRule.originRequest)
      : {};

    if (body.noTLSVerify === true) {
      nextOriginRequest.noTLSVerify = true;
    } else if (body.noTLSVerify === false) {
      delete nextOriginRequest.noTLSVerify;
    }

    const updatedRule = {
      hostname: hostCheck.hostname,
      service: serviceCheck.service,
    };
    if (pathCheck.path) {
      updatedRule.path = pathCheck.path;
    }
    if (Object.keys(nextOriginRequest).length > 0) {
      updatedRule.originRequest = nextOriginRequest;
    }

    const nextRoutes = fetched.routes.slice();
    nextRoutes[routeIndex] = updatedRule;

    const putRes = await putTunnelConfig(tunnelId, fetched.fullConfig, nextRoutes, fetched.catchAll);
    if (!putRes.ok) {
      return { statusCode: putRes.statusCode, ok: false, error: putRes.error };
    }

    const dns = await trySyncDnsCname(hostCheck.hostname, tunnelId);
    return {
      statusCode: 200,
      ok: true,
      route: putRes.routes[routeIndex],
      routes: putRes.routes,
      catch_all: putRes.catch_all,
      version: putRes.version,
      updated_at: putRes.updated_at,
      dns_status: dns.status,
      cname_record: dns.cname_record,
    };
  }

  async function deleteRoute(tunnelId, rawIndex) {
    if (!tunnelId || !String(tunnelId).trim()) {
      return { statusCode: 400, ok: false, error: "Missing tunnel id" };
    }

    const idxStr = String(rawIndex === undefined || rawIndex === null ? "" : rawIndex).trim();
    if (!/^\d+$/.test(idxStr)) {
      return { statusCode: 400, ok: false, error: "Invalid route index" };
    }
    const routeIndex = Number(idxStr);

    const fetched = await fetchRawTunnelConfig(String(tunnelId).trim());
    if (!fetched.ok) {
      return { statusCode: fetched.statusCode, ok: false, error: fetched.error };
    }

    if (routeIndex < 0 || routeIndex >= fetched.routes.length) {
      return { statusCode: 404, ok: false, error: "Route index not found" };
    }

    const removed = fetched.routes[routeIndex];
    const nextRoutes = fetched.routes.filter(function (_item, idx) {
      return idx !== routeIndex;
    });

    const putRes = await putTunnelConfig(tunnelId, fetched.fullConfig, nextRoutes, fetched.catchAll);
    if (!putRes.ok) {
      return { statusCode: putRes.statusCode, ok: false, error: putRes.error };
    }

    return {
      statusCode: 200,
      ok: true,
      removed: removed,
      routes: putRes.routes,
      catch_all: putRes.catch_all,
      version: putRes.version,
      updated_at: putRes.updated_at,
    };
  }

  async function reorderRoutes(tunnelId, rawFrom, rawTo) {
    if (!tunnelId || !String(tunnelId).trim()) {
      return { statusCode: 400, ok: false, error: "Missing tunnel id" };
    }

    const fromStr = String(rawFrom === undefined || rawFrom === null ? "" : rawFrom).trim();
    const toStr = String(rawTo === undefined || rawTo === null ? "" : rawTo).trim();
    if (!/^\d+$/.test(fromStr) || !/^\d+$/.test(toStr)) {
      return { statusCode: 400, ok: false, error: "from_index and to_index must be non-negative integers" };
    }

    const fromIndex = Number(fromStr);
    const toIndex = Number(toStr);

    const fetched = await fetchRawTunnelConfig(String(tunnelId).trim());
    if (!fetched.ok) {
      return { statusCode: fetched.statusCode, ok: false, error: fetched.error };
    }

    if (
      fromIndex < 0 ||
      fromIndex >= fetched.routes.length ||
      toIndex < 0 ||
      toIndex >= fetched.routes.length
    ) {
      return { statusCode: 400, ok: false, error: "Route reorder indices out of bounds" };
    }

    if (fromIndex === toIndex) {
      return {
        statusCode: 200,
        ok: true,
        routes: formatRoutesList(fetched.routes),
        catch_all: fetched.catchAll,
        version: fetched.result.version !== undefined ? fetched.result.version : null,
      };
    }

    const nextRoutes = fetched.routes.slice();
    const moved = nextRoutes.splice(fromIndex, 1)[0];
    nextRoutes.splice(toIndex, 0, moved);

    const putRes = await putTunnelConfig(tunnelId, fetched.fullConfig, nextRoutes, fetched.catchAll);
    if (!putRes.ok) {
      return { statusCode: putRes.statusCode, ok: false, error: putRes.error };
    }

    return {
      statusCode: 200,
      ok: true,
      routes: putRes.routes,
      catch_all: putRes.catch_all,
      version: putRes.version,
      updated_at: putRes.updated_at,
    };
  }

  async function updateCatchAll(tunnelId, rawService) {
    if (!tunnelId || !String(tunnelId).trim()) {
      return { statusCode: 400, ok: false, error: "Missing tunnel id" };
    }

    const serviceCheck = normalizeServiceTarget(rawService);
    if (!serviceCheck.valid) {
      return { statusCode: 400, ok: false, error: serviceCheck.error };
    }

    const fetched = await fetchRawTunnelConfig(String(tunnelId).trim());
    if (!fetched.ok) {
      return { statusCode: fetched.statusCode, ok: false, error: fetched.error };
    }

    const nextCatchAll = Object.assign({}, fetched.catchAll, {
      service: serviceCheck.service,
    });
    delete nextCatchAll.hostname;
    delete nextCatchAll.path;

    const putRes = await putTunnelConfig(tunnelId, fetched.fullConfig, fetched.routes, nextCatchAll);
    if (!putRes.ok) {
      return { statusCode: putRes.statusCode, ok: false, error: putRes.error };
    }

    return {
      statusCode: 200,
      ok: true,
      catch_all: putRes.catch_all,
      routes: putRes.routes,
      version: putRes.version,
      updated_at: putRes.updated_at,
    };
  }

  async function createPermanentTunnel(payload) {
    const body = payload || {};
    const tunnelName = typeof body.tunnel_name === "string" ? body.tunnel_name.trim() : "";
    if (!tunnelName) {
      return { statusCode: 400, success: false, error: "Tunnel name is required" };
    }

    const serviceCheck = normalizeServiceTarget(body.local_port);
    if (!serviceCheck.valid) {
      return { statusCode: 400, success: false, error: serviceCheck.error };
    }

    const hostCheck = normalizeHostname(body.public_domain);
    if (!hostCheck.valid) {
      return { statusCode: 400, success: false, error: hostCheck.error };
    }

    const creds = getCredentials();
    if (!creds.accountId || !creds.apiToken) {
      return {
        statusCode: 500,
        success: false,
        error: "Missing CF_ACCOUNT_ID or CF_API_TOKEN environment variable",
      };
    }

    const tunnelSecret = crypto.randomBytes(32).toString("base64");
    const createRes = await cfRequest("/accounts/" + creds.accountId + "/cfd_tunnel", {
      method: "POST",
      body: {
        name: tunnelName,
        tunnel_secret: tunnelSecret,
      },
    });

    if (!createRes.ok || !createRes.data || !createRes.data.result) {
      return {
        statusCode: createRes.status >= 400 && createRes.status < 500 ? createRes.status : 500,
        success: false,
        error: createRes.error,
      };
    }

    const tunnelId = createRes.data.result.id;

    const configRes = await cfRequest(
      "/accounts/" + creds.accountId + "/cfd_tunnel/" + encodeURIComponent(tunnelId) + "/configurations",
      {
        method: "PUT",
        body: {
          config: {
            ingress: [
              {
                hostname: hostCheck.hostname,
                service: serviceCheck.service,
              },
              { service: "http_status:404" },
            ],
          },
        },
      }
    );

    if (!configRes.ok) {
      return {
        statusCode: configRes.status >= 400 && configRes.status < 500 ? configRes.status : 500,
        success: false,
        error: "Tunnel created, but failed to write ingress configuration: " + configRes.error,
        tunnel_id: tunnelId,
      };
    }

    const tokenPayload = Buffer.from(
      JSON.stringify({
        a: creds.accountId,
        t: tunnelId,
        s: tunnelSecret,
      })
    ).toString("base64");

    try {
      const connector = spawnFn("cloudflared", ["tunnel", "run", "--token", tokenPayload]);
      if (connector && typeof connector.on === "function") {
        connector.on("error", function (err) {
          console.error("cloudflared connector error:", err);
        });
      }
      activeTunnels.set(tunnelId, connector);
    } catch (spawnErr) {
      console.error("Failed to spawn cloudflared:", spawnErr);
    }

    const dns = await trySyncDnsCname(hostCheck.hostname, tunnelId);

    return {
      statusCode: 200,
      success: true,
      tunnel_id: tunnelId,
      cname_target: tunnelId + ".cfargotunnel.com",
      token: tokenPayload,
      dns_status: dns.status,
      cname_record: dns.cname_record,
    };
  }

  async function deleteTunnel(tunnelId) {
    if (!tunnelId || !String(tunnelId).trim()) {
      return { statusCode: 400, success: false, error: "Missing tunnel id" };
    }

    const cleanId = String(tunnelId).trim();
    const connectorProcess = activeTunnels.get(cleanId);
    if (connectorProcess) {
      try {
        connectorProcess.kill();
      } catch (_err) {
        // Ignore errors stopping already exited local connector.
      }
      activeTunnels.delete(cleanId);
    }

    const creds = getCredentials();
    if (!creds.accountId || !creds.apiToken) {
      return {
        statusCode: 500,
        success: false,
        error: "Missing CF_ACCOUNT_ID or CF_API_TOKEN environment variable",
      };
    }

    const deleteRes = await cfRequest(
      "/accounts/" + creds.accountId + "/cfd_tunnel/" + encodeURIComponent(cleanId),
      { method: "DELETE" }
    );

    if (!deleteRes.ok) {
      return {
        statusCode: deleteRes.status >= 400 && deleteRes.status < 500 ? deleteRes.status : 500,
        success: false,
        error: deleteRes.error,
        details: deleteRes.data && deleteRes.data.errors ? deleteRes.data.errors : undefined,
      };
    }

    return {
      statusCode: 200,
      success: true,
      message: "Tunnel successfully deleted from Cloudflare and local connector stopped.",
    };
  }

  return {
    listTunnels: listTunnels,
    getTunnelConfig: getTunnelConfig,
    trySyncDnsCname: trySyncDnsCname,
    addRoute: addRoute,
    updateRoute: updateRoute,
    deleteRoute: deleteRoute,
    reorderRoutes: reorderRoutes,
    updateCatchAll: updateCatchAll,
    createPermanentTunnel: createPermanentTunnel,
    deleteTunnel: deleteTunnel,
  };
}

module.exports = {
  cleanEnvToken: cleanEnvToken,
  normalizeHostname: normalizeHostname,
  normalizeRoutePath: normalizeRoutePath,
  normalizeServiceTarget: normalizeServiceTarget,
  extractPortFromService: extractPortFromService,
  buildPublicUrl: buildPublicUrl,
  splitIngressRules: splitIngressRules,
  buildIngressPayload: buildIngressPayload,
  formatRoutesList: formatRoutesList,
  summarizeTunnel: summarizeTunnel,
  createCloudflareManager: createCloudflareManager,
};
