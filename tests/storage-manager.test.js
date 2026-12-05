const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { Duplex } = require("node:stream");
const AdmZip = require("adm-zip");
const express = require("express");

const { createApp } = require("../server/server");
const {
  normalizeRelativePath,
  validateEntryName,
  extractZipSafely,
  createStorageManager,
} = require("../server/storage-manager");

function invokeApp(app, method, url, options = {}) {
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
    req.headers = Object.assign({}, options.headers || {});

    let rawBuffer = null;
    if (Buffer.isBuffer(options.rawBody)) {
      rawBuffer = options.rawBody;
      if (!req.headers["content-length"]) {
        req.headers["content-length"] = String(rawBuffer.length);
      }
    } else if (options.body !== undefined) {
      const jsonStr = JSON.stringify(options.body);
      rawBuffer = Buffer.from(jsonStr, "utf8");
      req.headers["content-type"] = "application/json";
      req.headers["content-length"] = String(rawBuffer.length);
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
      const buffer = Buffer.concat(chunks);
      const rawText = buffer.toString("utf8");
      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch (_err) {
        json = null;
      }
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        buffer,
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
      if (rawBuffer) {
        req.push(rawBuffer);
      }
      req.complete = true;
      req.push(null);
    });
  });
}

function buildMultipartBody(fieldName, files) {
  const boundary = "----UbuntuMatrixBoundary" + Date.now();
  const parts = [];

  for (const file of files) {
    const header =
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${file.filename}"\r\n` +
      `Content-Type: ${file.contentType || "application/octet-stream"}\r\n\r\n`;
    parts.push(Buffer.from(header, "utf8"));
    parts.push(Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, "utf8"));
    parts.push(Buffer.from("\r\n", "utf8"));
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    boundary,
    body: Buffer.concat(parts),
  };
}

test("storage-manager unit tests: path sandboxing, sorting, hidden filter, CRUD, and Zip Slip protection", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ubuntu-matrix-storage-unit-"));
  const homeDir = path.join(tmpRoot, "home");
  const hddDir = path.join(tmpRoot, "hdd");
  fs.mkdirSync(path.join(homeDir, "Alpha", "Nested"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".secret"), { recursive: true });
  fs.mkdirSync(hddDir, { recursive: true });
  fs.writeFileSync(path.join(homeDir, "zeta.txt"), "zeta", "utf8");
  fs.writeFileSync(path.join(homeDir, "beta.log"), "beta", "utf8");
  fs.writeFileSync(path.join(homeDir, ".env"), "SECRET=1", "utf8");

  try {
    assert.deepEqual(normalizeRelativePath("~/Alpha\\Nested/"), {
      valid: true,
      relativePath: "Alpha/Nested",
      error: null,
    });
    assert.equal(validateEntryName("bad/name").valid, false);
    assert.equal(validateEntryName("..").valid, false);
    assert.equal(validateEntryName("good-folder").valid, true);

    const manager = createStorageManager({
      roots: [
        { id: "home", label: "Home (~)", path: homeDir },
        { id: "hdd", label: "Storage HDD (/mnt/hdd)", path: hddDir },
      ],
    });

    // Traversal & unknown root blocked
    assert.equal(manager.resolveStoragePath("home", "../hdd").statusCode, 403);
    assert.equal(manager.resolveStoragePath("unknown", "").statusCode, 400);

    // Listing sorts folders before files and filters dotfiles by default
    const listDefault = manager.listDirectory({ rootId: "home", relativePath: "" });
    assert.equal(listDefault.statusCode, 200);
    assert.deepEqual(
      listDefault.entries.map((e) => `${e.type}:${e.name}`),
      ["directory:Alpha", "file:beta.log", "file:zeta.txt"]
    );
    assert.equal(listDefault.entries[0].has_children, true);

    const listHidden = manager.listDirectory({ rootId: "home", relativePath: "", showHidden: true });
    assert.equal(listHidden.entries.some((e) => e.name === ".secret"), true);
    assert.equal(listHidden.entries.some((e) => e.name === ".env"), true);

    // Tree children returns subdirectories only
    const treeRoot = manager.getTreeChildren({ rootId: "home", relativePath: "" });
    assert.deepEqual(treeRoot.children.map((c) => c.name), ["Alpha"]);

    // CRUD: mkdir, rename, delete, root guard
    const mkRes = manager.createFolder({ rootId: "home", parentPath: "Alpha", name: "Created" });
    assert.equal(mkRes.statusCode, 200);
    assert.equal(manager.createFolder({ rootId: "home", parentPath: "Alpha", name: "Created" }).statusCode, 409);

    const renRes = manager.renameEntry({ rootId: "home", relativePath: "Alpha/Created", newName: "Renamed" });
    assert.equal(renRes.statusCode, 200);
    assert.equal(fs.existsSync(path.join(homeDir, "Alpha", "Renamed")), true);

    assert.equal(manager.renameEntry({ rootId: "home", relativePath: "", newName: "nope" }).statusCode, 400);
    assert.equal(manager.deleteEntry({ rootId: "home", relativePath: "" }).statusCode, 400);

    const delRes = manager.deleteEntry({ rootId: "home", relativePath: "Alpha/Renamed" });
    assert.equal(delRes.statusCode, 200);
    assert.equal(fs.existsSync(path.join(homeDir, "Alpha", "Renamed")), false);

    // Zip Slip protection
    const slipZipPath = path.join(tmpRoot, "slip.zip");
    const slipZip = new AdmZip();
    slipZip.addFile("escaped.txt", Buffer.from("evil", "utf8"));
    slipZip.getEntries()[0].entryName = "../../escaped.txt";
    slipZip.writeZip(slipZipPath);

    assert.throws(
      () => extractZipSafely(slipZipPath, path.join(homeDir, "Alpha"), homeDir),
      /Access Denied/
    );
    assert.equal(fs.existsSync(path.join(tmpRoot, "escaped.txt")), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("storage Express API integration: roots, list, tree, mkdir, rename, download, delete, and upload", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ubuntu-matrix-storage-api-"));
  const homeDir = path.join(tmpRoot, "home");
  const hddDir = path.join(tmpRoot, "hdd");
  fs.mkdirSync(path.join(homeDir, "Projects", "App"), { recursive: true });
  fs.mkdirSync(hddDir, { recursive: true });
  fs.writeFileSync(path.join(homeDir, "Projects", "hello.txt"), "hello world", "utf8");

  const app = createApp({
    pm2: { list: (cb) => cb(null, []), describe: (id, cb) => cb(null, []) },
    storageRoots: [
      { id: "home", label: "Home (~)", path: homeDir },
      { id: "hdd", label: "Storage HDD (/mnt/hdd)", path: hddDir },
    ],
    enableSysinfo: false,
    minecraftRouter: express.Router(),
  });

  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // 1. Roots and directory listing
  const rootsRes = await invokeApp(app, "GET", "/api/storage/roots");
  assert.equal(rootsRes.status, 200);
  assert.equal((await rootsRes.json()).roots.length, 2);

  const listRes = await invokeApp(app, "GET", "/api/storage/list?root=home&path=Projects");
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.counts.folders, 1);
  assert.equal(listJson.counts.files, 1);
  assert.equal(listJson.breadcrumbs.length, 2);

  const treeRes = await invokeApp(app, "GET", "/api/storage/tree?root=home&path=Projects");
  assert.equal(treeRes.status, 200);
  assert.deepEqual((await treeRes.json()).children.map((c) => c.name), ["App"]);

  // 2. Mkdir, rename, download, delete
  const mkRes = await invokeApp(app, "POST", "/api/storage/mkdir", {
    body: { root: "hdd", parent_path: "", name: "Backups" },
  });
  assert.equal(mkRes.status, 200);
  assert.equal(fs.existsSync(path.join(hddDir, "Backups")), true);

  const renRes = await invokeApp(app, "POST", "/api/storage/rename", {
    body: { root: "hdd", path: "Backups", new_name: "Archives" },
  });
  assert.equal(renRes.status, 200);
  assert.equal(fs.existsSync(path.join(hddDir, "Archives")), true);

  const dlRes = await invokeApp(app, "GET", "/api/storage/download?root=home&path=Projects/hello.txt");
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.text, "hello world");

  const dlDirRes = await invokeApp(app, "GET", "/api/storage/download?root=home&path=Projects");
  assert.equal(dlDirRes.status, 400);

  // 3. Regular multi-file upload into browsed folder
  const regForm = buildMultipartBody("files", [
    { filename: "notes.txt", content: "note-1", contentType: "text/plain" },
    { filename: "config.json", content: '{"ok":true}', contentType: "application/json" },
  ]);
  const regUploadRes = await invokeApp(
    app,
    "POST",
    "/api/upload?root=hdd&dest=Archives",
    {
      headers: { "content-type": `multipart/form-data; boundary=${regForm.boundary}` },
      rawBody: regForm.body,
    }
  );
  assert.equal(regUploadRes.status, 200);
  assert.equal(fs.readFileSync(path.join(hddDir, "Archives", "notes.txt"), "utf8"), "note-1");
  assert.equal(fs.readFileSync(path.join(hddDir, "Archives", "config.json"), "utf8"), '{"ok":true}');

  // 4. Zip upload with extract_zip=true extracts and removes archive
  const goodZip = new AdmZip();
  goodZip.addFile("bundle/readme.md", Buffer.from("# Bundle", "utf8"));
  const zipForm1 = buildMultipartBody("file", [
    { filename: "bundle.zip", content: goodZip.toBuffer(), contentType: "application/zip" },
  ]);
  const zipRes1 = await invokeApp(
    app,
    "POST",
    "/api/upload?root=home&dest=Projects/App&extract_zip=true",
    {
      headers: { "content-type": `multipart/form-data; boundary=${zipForm1.boundary}` },
      rawBody: zipForm1.body,
    }
  );
  assert.equal(zipRes1.status, 200);
  assert.equal(fs.readFileSync(path.join(homeDir, "Projects", "App", "bundle", "readme.md"), "utf8"), "# Bundle");
  assert.equal(fs.existsSync(path.join(homeDir, "Projects", "App", "bundle.zip")), false);

  // 5. Zip upload with extract_zip=false preserves archive
  const zipForm2 = buildMultipartBody("files", [
    { filename: "keep.zip", content: goodZip.toBuffer(), contentType: "application/zip" },
  ]);
  const zipRes2 = await invokeApp(
    app,
    "POST",
    "/api/upload?root=home&dest=Projects/App&extract_zip=false",
    {
      headers: { "content-type": `multipart/form-data; boundary=${zipForm2.boundary}` },
      rawBody: zipForm2.body,
    }
  );
  assert.equal(zipRes2.status, 200);
  assert.equal(fs.existsSync(path.join(homeDir, "Projects", "App", "keep.zip")), true);

  // 6. Path traversal upload destination rejected with 403
  const travForm = buildMultipartBody("files", [
    { filename: "evil.txt", content: "bad", contentType: "text/plain" },
  ]);
  const travRes = await invokeApp(
    app,
    "POST",
    "/api/upload?root=home&dest=../escape",
    {
      headers: { "content-type": `multipart/form-data; boundary=${travForm.boundary}` },
      rawBody: travForm.body,
    }
  );
  assert.equal(travRes.status, 403);
  assert.equal(fs.existsSync(path.join(tmpRoot, "escape")), false);

  // 7. Delete file and folder cleanly
  const delRes = await invokeApp(app, "DELETE", "/api/storage/delete", {
    body: { root: "hdd", path: "Archives" },
  });
  assert.equal(delRes.status, 200);
  assert.equal(fs.existsSync(path.join(hddDir, "Archives")), false);
});
