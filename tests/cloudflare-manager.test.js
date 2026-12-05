const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Duplex } = require("node:stream");
const express = require("express");

const { createApp } = require("../server/server");
const {
  normalizeHostname,
  normalizeRoutePath,
  normalizeServiceTarget,
  extractPortFromService,
  buildPublicUrl,
  splitIngressRules,
  buildIngressPayload,
  summarizeTunnel,
} = require("../server/cloudflare-manager");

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
      const rawText = Buffer.concat(chunks).toString("utf8");
      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch (_err) {
        json = null;
      }
      resolve({
        status: res.statusCode,
        text: rawText,
        json: async () => json,
      });
      return result;
    };

    app.handle(req, res, (err) => {
      if (err) {
        reject(err);
      }
    });

    process.nextTick(() => {
      if (rawBody) {
        req.push(rawBody);
      }
      req.push(null);
    });
  });
}

test("Cloudflare pure helpers validate hostnames, paths, services, public URLs, and ingress splitting", () => {
  assert.deepEqual(normalizeHostname("HTTPS://App.BartoszP.dev/"), {
    valid: true,
    hostname: "app.bartoszp.dev",
    error: null,
  });
  assert.equal(normalizeHostname("*.bartoszp.dev").valid, true);
  assert.equal(normalizeHostname("localhost").valid, false);
  assert.equal(normalizeHostname("bad host.dev").valid, false);

  assert.deepEqual(normalizeRoutePath(""), { valid: true, path: undefined, error: null });
  assert.deepEqual(normalizeRoutePath("api/v1"), { valid: true, path: "/api/v1", error: null });
  assert.equal(normalizeRoutePath("/bad path").valid, false);

  assert.deepEqual(normalizeServiceTarget("3004"), {
    valid: true,
    service: "http://localhost:3004",
    port: 3004,
    protocol: "http",
    error: null,
  });
  assert.deepEqual(normalizeServiceTarget("http://127.0.0.1:3003/"), {
    valid: true,
    service: "http://127.0.0.1:3003",
    port: 3003,
    protocol: "http",
    error: null,
  });
  assert.equal(normalizeServiceTarget("ssh://localhost:22").valid, true);
  assert.equal(normalizeServiceTarget("http_status:404").valid, true);
  assert.equal(normalizeServiceTarget("ftp://bad").valid, false);

  assert.equal(extractPortFromService("http://localhost:3002"), 3002);
  assert.equal(extractPortFromService("ssh://localhost:22"), null);

  assert.equal(buildPublicUrl("library.bartoszp.dev", "/api", "http://localhost:3004"), "https://library.bartoszp.dev/api");
  assert.equal(buildPublicUrl("*.bartoszp.dev", "", "http://localhost:3004"), null);
  assert.equal(buildPublicUrl("ssh.bartoszp.dev", "", "ssh://localhost:22"), null);

  const split = splitIngressRules([
    { hostname: "www.bartoszp.dev", service: "http://localhost:3002" },
    { hostname: "www.bartpio-site.com", service: "http://localhost:3000", originRequest: { noTLSVerify: true } },
    { service: "http_status:404", originRequest: {} },
  ]);
  assert.equal(split.routes.length, 2);
  assert.equal(split.catchAll.service, "http_status:404");

  const rebuilt = buildIngressPayload(split.routes, split.catchAll);
  assert.equal(rebuilt.length, 3);
  assert.equal(rebuilt[2].service, "http_status:404");
  assert.equal(rebuilt[1].originRequest.noTLSVerify, true);
});

test("summarizeTunnel formats real bartpio-tunnel data cleanly", () => {
  const realShapeTunnel = {
    id: "cb35ea7c-4cc3-406c-a0c4-21e07d90186a",
    name: "bartpio-tunnel",
    status: "healthy",
    created_at: "2026-06-05T18:47:35.270315Z",
    conns_active_at: "2026-11-26T12:52:48.633569Z",
    remote_config: true,
    tun_type: "cfd_tunnel",
    connections: [
      { colo_name: "lhr18", client_version: "2026.10.2", origin_ip: "86.22.164.183", is_pending_reconnect: false },
      { colo_name: "man01", client_version: "2026.10.2", origin_ip: "86.22.164.183", is_pending_reconnect: false },
      { colo_name: "lhr16", client_version: "2026.10.2", origin_ip: "86.22.164.183", is_pending_reconnect: false },
    ],
  };

  const realShapeConfig = {
    version: 12,
    created_at: "2026-11-30T18:18:37.829750Z",
    config: {
      ingress: [
        { hostname: "www.bartoszp.dev", service: "http://localhost:3002" },
        { hostname: "www.bartpio-site.com", service: "http://localhost:3000", originRequest: {} },
        { hostname: "library.bartoszp.dev", service: "http://localhost:3004" },
        { hostname: "schedulite.bartoszp.dev", service: "http://127.0.0.1:3003" },
        { service: "http_status:404", originRequest: {} },
      ],
    },
  };

  const summary = summarizeTunnel(realShapeTunnel, realShapeConfig);
  assert.equal(summary.cname_target, "cb35ea7c-4cc3-406c-a0c4-21e07d90186a.cfargotunnel.com");
  assert.equal(summary.route_count, 4);
  assert.equal(summary.connection_count, 3);
  assert.deepEqual(summary.colos, ["lhr16", "lhr18", "man01"]);
  assert.deepEqual(summary.client_versions, ["2026.10.2"]);
  assert.equal(summary.routes[2].public_url, "https://library.bartoszp.dev");
  assert.equal(summary.routes[2].port, 3004);
  assert.equal(summary.routes[3].port, 3003);
  assert.equal(summary.catch_all.service, "http_status:404");
});

function createFakeCloudflareFetch(options = {}) {
  const tunnels = [
    {
      id: "tunnel-1",
      name: "bartpio-tunnel",
      status: "healthy",
      created_at: "2026-06-05T18:47:35Z",
      conns_active_at: "2026-11-26T12:52:48Z",
      remote_config: true,
      tun_type: "cfd_tunnel",
      connections: [
        { colo_name: "lhr18", client_version: "2026.10.2", origin_ip: "86.22.164.183", opened_at: "2026-12-02T01:00:53Z" },
      ],
    },
  ];

  const configs = new Map([
    [
      "tunnel-1",
      {
        version: 12,
        created_at: "2026-11-30T18:18:37Z",
        config: {
          "warp-routing": { enabled: false },
          ingress: [
            { hostname: "www.bartoszp.dev", service: "http://localhost:3002", originRequest: { connectTimeout: 10 } },
            { hostname: "library.bartoszp.dev", service: "http://localhost:3004" },
            { service: "http_status:404" },
          ],
        },
      },
    ],
  ]);

  const zones = [
    { id: "zone-1", name: "bartoszp.dev", status: "active" },
  ];

  let nextTunnelNum = 2;

  async function fakeFetch(url, init = {}) {
    const method = (init.method || "GET").toUpperCase();
    const parsedUrl = new URL(url);
    const p = parsedUrl.pathname;
    const body = init.body ? JSON.parse(init.body) : null;

    if (p.endsWith("/cfd_tunnel") && method === "GET") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: tunnels }),
      };
    }

    if (p.endsWith("/cfd_tunnel") && method === "POST") {
      const id = "tunnel-" + nextTunnelNum++;
      const created = {
        id,
        name: body.name,
        status: "inactive",
        created_at: "2026-12-05T15:00:00Z",
        remote_config: true,
        tun_type: "cfd_tunnel",
        connections: [],
      };
      tunnels.push(created);
      configs.set(id, { version: 1, created_at: "2026-12-05T15:00:00Z", config: { ingress: [] } });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: created }),
      };
    }

    const cfgMatch = p.match(/\/cfd_tunnel\/([^/]+)\/configurations$/);
    if (cfgMatch) {
      const id = decodeURIComponent(cfgMatch[1]);
      if (!configs.has(id)) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ success: false, errors: [{ message: "Tunnel not found" }] }),
        };
      }
      if (method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: configs.get(id) }),
        };
      }
      if (method === "PUT") {
        const current = configs.get(id);
        const updated = {
          version: current.version + 1,
          created_at: "2026-12-05T15:20:00Z",
          config: body.config,
        };
        configs.set(id, updated);
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: updated }),
        };
      }
    }

    const delMatch = p.match(/\/cfd_tunnel\/([^/]+)$/);
    if (delMatch && method === "DELETE") {
      const id = decodeURIComponent(delMatch[1]);
      if (options.failDeleteWithActiveConns && id === "tunnel-1") {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            success: false,
            errors: [{ message: "Cannot delete tunnel because it has active connections" }],
          }),
        };
      }
      const idx = tunnels.findIndex((t) => t.id === id);
      if (idx === -1) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ success: false, errors: [{ message: "Tunnel not found" }] }),
        };
      }
      tunnels.splice(idx, 1);
      configs.delete(id);
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: { id } }),
      };
    }

    if (p.endsWith("/zones") && method === "GET") {
      if (options.failZones) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: zones }),
      };
    }

    if (p.includes("/dns_records")) {
      // Simulate real token lacking DNS scope (code 10000)
      return {
        ok: false,
        status: 403,
        json: async () => ({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }),
      };
    }

    return {
      ok: false,
      status: 404,
      json: async () => ({ success: false, errors: [{ message: "Unhandled endpoint " + p }] }),
    };
  }

  return { fakeFetch, configs, tunnels };
}

test("Cloudflare API integration: list enriched tunnels, route CRUD, reorder, catch-all, create/delete, and DNS fallback", async () => {
  const { fakeFetch, configs } = createFakeCloudflareFetch({ failDeleteWithActiveConns: true });
  const spawnedCmds = [];

  const app = createApp({
    pm2: { list: (cb) => cb(null, []), describe: (id, cb) => cb(null, []) },
    fetch: fakeFetch,
    spawn: (cmd, args) => {
      spawnedCmds.push({ cmd, args });
      return { kill() {}, on() {} };
    },
    getCloudflareCredentials: () => ({ accountId: "acct-123", apiToken: "tok-xyz" }),
    enableSysinfo: false,
    minecraftRouter: express.Router(),
  });

  // 1. Enriched list
  const listRes = await invokeApp(app, "GET", "/api/get-cloudflare-tunnels");
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.tunnels.length, 1);
  assert.equal(listData.tunnels[0].route_count, 2);
  assert.equal(listData.tunnels[0].connection_count, 1);
  assert.deepEqual(listData.tunnels[0].colos, ["lhr18"]);
  assert.equal(listData.tunnels[0].cname_target, "tunnel-1.cfargotunnel.com");
  assert.equal(listData.zones[0].name, "bartoszp.dev");

  // 2. Add route (bare port normalizes, preserves warp-routing + existing originRequest + catch-all, handles DNS 10000 gracefully)
  const addRes = await invokeApp(app, "POST", "/api/cloudflare/tunnels/tunnel-1/routes", {
    hostname: "tts.bartoszp.dev",
    path: "api",
    service: "5000",
    noTLSVerify: true,
  });
  assert.equal(addRes.status, 200);
  const addData = await addRes.json();
  assert.equal(addData.ok, true);
  assert.equal(addData.routes.length, 3);
  assert.equal(addData.route.service, "http://localhost:5000");
  assert.equal(addData.route.path, "/api");
  assert.equal(addData.route.public_url, "https://tts.bartoszp.dev/api");
  assert.equal(addData.route.no_tls_verify, true);
  assert.equal(addData.dns_status, "manual_required");
  assert.equal(addData.cname_record.target, "tunnel-1.cfargotunnel.com");
  assert.deepEqual(configs.get("tunnel-1").config["warp-routing"], { enabled: false });
  assert.equal(configs.get("tunnel-1").config.ingress.at(-1).service, "http_status:404");

  // 3. Reject duplicate route and invalid inputs
  const dupRes = await invokeApp(app, "POST", "/api/cloudflare/tunnels/tunnel-1/routes", {
    hostname: "tts.bartoszp.dev",
    path: "/api",
    service: "5000",
  });
  assert.equal(dupRes.status, 409);

  const badHostRes = await invokeApp(app, "POST", "/api/cloudflare/tunnels/tunnel-1/routes", {
    hostname: "not-a-domain",
    service: "3000",
  });
  assert.equal(badHostRes.status, 400);

  // 4. Update route preserves extra originRequest keys (connectTimeout: 10)
  const updateRes = await invokeApp(app, "PUT", "/api/cloudflare/tunnels/tunnel-1/routes/0", {
    hostname: "www.bartoszp.dev",
    service: "http://localhost:3099",
    noTLSVerify: true,
  });
  assert.equal(updateRes.status, 200);
  const updatedRule0 = configs.get("tunnel-1").config.ingress[0];
  assert.equal(updatedRule0.service, "http://localhost:3099");
  assert.equal(updatedRule0.originRequest.connectTimeout, 10);
  assert.equal(updatedRule0.originRequest.noTLSVerify, true);

  // 5. Reorder routes moves index 2 to 0 while keeping catch-all last
  const reorderRes = await invokeApp(app, "POST", "/api/cloudflare/tunnels/tunnel-1/routes/reorder", {
    from_index: 2,
    to_index: 0,
  });
  assert.equal(reorderRes.status, 200);
  const reorderData = await reorderRes.json();
  assert.equal(reorderData.routes[0].hostname, "tts.bartoszp.dev");
  assert.equal(configs.get("tunnel-1").config.ingress.at(-1).service, "http_status:404");

  // 6. Delete route removes only targeted route
  const delRouteRes = await invokeApp(app, "DELETE", "/api/cloudflare/tunnels/tunnel-1/routes/0");
  assert.equal(delRouteRes.status, 200);
  const delRouteData = await delRouteRes.json();
  assert.equal(delRouteData.routes.length, 2);
  assert.equal(configs.get("tunnel-1").config.ingress.at(-1).service, "http_status:404");

  // 7. Update catch-all fallback
  const catchRes = await invokeApp(app, "PUT", "/api/cloudflare/tunnels/tunnel-1/catch-all", {
    service: "http_status:503",
  });
  assert.equal(catchRes.status, 200);
  assert.equal((await catchRes.json()).catch_all.service, "http_status:503");

  // 8. Create permanent tunnel validates & spawns connector & returns CNAME hint
  const createRes = await invokeApp(app, "POST", "/api/create-permanent-tunnel", {
    tunnel_name: "staging-tunnel",
    local_port: "3800",
    public_domain: "staging.bartoszp.dev",
  });
  assert.equal(createRes.status, 200);
  const createData = await createRes.json();
  assert.equal(createData.success, true);
  assert.equal(createData.tunnel_id, "tunnel-2");
  assert.equal(spawnedCmds.length, 1);
  assert.equal(createData.dns_status, "manual_required");

  // 9. Deleting tunnel with active connections surfaces Cloudflare error cleanly
  const failDelRes = await invokeApp(app, "DELETE", "/api/delete-tunnel", {
    tunnel_id: "tunnel-1",
  });
  assert.equal(failDelRes.status, 400);
  assert.match((await failDelRes.json()).error, /active connections/);

  // 10. Deleting tunnel-2 succeeds
  const okDelRes = await invokeApp(app, "DELETE", "/api/delete-tunnel", {
    tunnel_id: "tunnel-2",
  });
  assert.equal(okDelRes.status, 200);
  assert.equal((await okDelRes.json()).success, true);
});
