const fs = require("fs");
const path = require("path");
const os = require("os");
const AdmZip = require("adm-zip");

/**
 * Builds the default storage roots available on the host.
 */
function getDefaultRoots() {
  const roots = [
    {
      id: "home",
      label: "Home (~)",
      path: path.resolve(os.homedir()),
    },
  ];

  if (fs.existsSync("/mnt/hdd")) {
    roots.push({
      id: "hdd",
      label: "Storage HDD (/mnt/hdd)",
      path: path.resolve("/mnt/hdd"),
    });
  }

  return roots;
}

/**
 * Normalizes a relative storage path string and checks for null bytes.
 */
function normalizeRelativePath(raw) {
  if (raw === undefined || raw === null) {
    return { valid: true, relativePath: "", error: null };
  }

  const str = String(raw);
  if (str.includes("\0")) {
    return { valid: false, relativePath: "", error: "Path contains invalid null byte" };
  }

  let trimmed = str.trim();
  if (!trimmed || trimmed === "." || trimmed === "~" || trimmed === "~/" || trimmed === "~\\") {
    return { valid: true, relativePath: "", error: null };
  }

  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    trimmed = trimmed.slice(2);
  }

  trimmed = trimmed.replace(/\\/g, "/");
  trimmed = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");

  if (!trimmed || trimmed === ".") {
    return { valid: true, relativePath: "", error: null };
  }

  return { valid: true, relativePath: trimmed, error: null };
}

/**
 * Validates a single file or folder name (no slashes, traversal, or control characters).
 */
function validateEntryName(name) {
  if (typeof name !== "string") {
    return { valid: false, name: "", error: "Name is required" };
  }

  if (name.includes("\0")) {
    return { valid: false, name: "", error: "Name contains invalid null byte" };
  }

  const trimmed = name.trim();
  if (!trimmed) {
    return { valid: false, name: "", error: "Name cannot be empty" };
  }

  if (trimmed === "." || trimmed === "..") {
    return { valid: false, name: "", error: "Invalid folder or file name" };
  }

  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return { valid: false, name: "", error: "Name cannot contain path separators" };
  }

  if (trimmed.length > 255) {
    return { valid: false, name: "", error: "Name is too long (max 255 characters)" };
  }

  return { valid: true, name: trimmed, error: null };
}

/**
 * Checks whether a resolved path stays within realRoot (walking up to nearest existing ancestor when target doesn't exist yet).
 */
function isRealPathInsideRoot(targetPath, rootBase) {
  const realRoot = fs.existsSync(rootBase) ? fs.realpathSync(rootBase) : path.resolve(rootBase);

  let probe = targetPath;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) {
      break;
    }
    probe = parent;
  }

  if (!fs.existsSync(probe)) {
    return false;
  }

  const realProbe = fs.realpathSync(probe);
  return realProbe === realRoot || realProbe.startsWith(realRoot + path.sep);
}

/**
 * Extracts a .zip archive into destDir after checking every entry for Zip Slip traversal.
 */
function extractZipSafely(zipPath, destDir, rootBase) {
  const realDest = fs.realpathSync(destDir);
  const realRoot = rootBase && fs.existsSync(rootBase) ? fs.realpathSync(rootBase) : realDest;
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const entryName = entry.entryName || "";
    if (entryName.includes("\0")) {
      throw new Error("Access Denied: Zip entry contains null byte");
    }

    const resolvedEntry = path.resolve(realDest, entryName);
    const insideDest = resolvedEntry === realDest || resolvedEntry.startsWith(realDest + path.sep);
    const insideRoot = resolvedEntry === realRoot || resolvedEntry.startsWith(realRoot + path.sep);

    if (!insideDest || !insideRoot) {
      throw new Error("Access Denied: Zip entry escapes target directory (" + entryName + ")");
    }
  }

  zip.extractAllTo(realDest, true);
  return entries.length;
}

/**
 * Checks quickly whether a directory has at least one readable subdirectory.
 */
function hasSubdirectories(dirPath, showHidden) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (!showHidden && entry.name.startsWith(".")) {
        continue;
      }

      if (entry.isDirectory()) {
        return true;
      }

      if (entry.isSymbolicLink()) {
        try {
          const stat = fs.statSync(path.join(dirPath, entry.name));
          if (stat.isDirectory()) {
            return true;
          }
        } catch (_err) {
          // Ignore broken symlinks.
        }
      }
    }
  } catch (_err) {
    return false;
  }

  return false;
}

/**
 * Builds breadcrumb segments from a storage root and relative path.
 */
function buildBreadcrumbs(root, relativePath) {
  const crumbs = [
    {
      name: root.label,
      path: "",
    },
  ];

  if (!relativePath) {
    return crumbs;
  }

  const segments = relativePath.split("/").filter(Boolean);
  let acc = "";
  for (let i = 0; i < segments.length; i += 1) {
    acc = acc ? acc + "/" + segments[i] : segments[i];
    crumbs.push({
      name: segments[i],
      path: acc,
    });
  }

  return crumbs;
}

/**
 * Creates a sandboxed file storage manager supporting multiple roots, directory trees, CRUD, and safe uploads.
 */
function createStorageManager(deps) {
  const cfg = deps || {};
  const rootsList = Array.isArray(cfg.roots) && cfg.roots.length > 0
    ? cfg.roots.map(function (r) {
        return {
          id: String(r.id),
          label: String(r.label || r.id),
          path: path.resolve(r.path),
        };
      })
    : getDefaultRoots();

  const defaultRootId = cfg.defaultRootId || rootsList[0].id;

  function findRoot(rootId) {
    if (!rootId || String(rootId).trim() === "") {
      return rootsList.find(function (r) { return r.id === defaultRootId; }) || rootsList[0];
    }

    const cleanId = String(rootId).trim();
    return rootsList.find(function (r) {
      return r.id === cleanId;
    }) || null;
  }

  function resolveStoragePath(rootId, relativeInput) {
    const root = findRoot(rootId);
    if (!root) {
      return {
        valid: false,
        statusCode: 400,
        root: null,
        fullPath: null,
        relativePath: "",
        displayPath: "",
        error: "Unknown storage root",
      };
    }

    const norm = normalizeRelativePath(relativeInput);
    if (!norm.valid) {
      return {
        valid: false,
        statusCode: 400,
        root: root,
        fullPath: null,
        relativePath: "",
        displayPath: "",
        error: norm.error,
      };
    }

    const rootBase = path.resolve(root.path);
    const fullPath = norm.relativePath
      ? path.resolve(rootBase, norm.relativePath)
      : rootBase;

    const lexicallyInside = fullPath === rootBase || fullPath.startsWith(rootBase + path.sep);
    if (!lexicallyInside) {
      return {
        valid: false,
        statusCode: 403,
        root: root,
        fullPath: null,
        relativePath: "",
        displayPath: "",
        error: "Access Denied: Path escapes storage root",
      };
    }

    if (!isRealPathInsideRoot(fullPath, rootBase)) {
      return {
        valid: false,
        statusCode: 403,
        root: root,
        fullPath: null,
        relativePath: "",
        displayPath: "",
        error: "Access Denied: Target resolves outside storage root",
      };
    }

    const relFromRoot = fullPath === rootBase
      ? ""
      : path.relative(rootBase, fullPath).split(path.sep).join("/");

    const displayPath = root.id === "home"
      ? (relFromRoot ? "~/" + relFromRoot : "~/")
      : (relFromRoot ? root.path.replace(/\\/g, "/") + "/" + relFromRoot : root.path.replace(/\\/g, "/"));

    return {
      valid: true,
      statusCode: 200,
      root: root,
      fullPath: fullPath,
      relativePath: relFromRoot,
      displayPath: displayPath,
      error: null,
    };
  }

  function listRoots() {
    return {
      statusCode: 200,
      roots: rootsList.map(function (r) {
        return {
          id: r.id,
          label: r.label,
          path: r.path,
        };
      }),
    };
  }

  function listDirectory(params) {
    const opts = params || {};
    const showHidden = Boolean(opts.showHidden);
    const resolved = resolveStoragePath(opts.rootId, opts.relativePath);

    if (!resolved.valid) {
      return { statusCode: resolved.statusCode, error: resolved.error };
    }

    if (!fs.existsSync(resolved.fullPath)) {
      return { statusCode: 404, error: "Directory not found" };
    }

    let targetStat;
    try {
      targetStat = fs.statSync(resolved.fullPath);
    } catch (err) {
      return { statusCode: 403, error: "Unable to access directory: " + err.message };
    }

    if (!targetStat.isDirectory()) {
      return { statusCode: 400, error: "Target path is not a directory" };
    }

    let dirents;
    try {
      dirents = fs.readdirSync(resolved.fullPath, { withFileTypes: true });
    } catch (err) {
      return { statusCode: 403, error: "Unable to read directory: " + err.message };
    }

    const entries = [];
    let foldersCount = 0;
    let filesCount = 0;

    for (let i = 0; i < dirents.length; i += 1) {
      const dirent = dirents[i];
      const isHidden = dirent.name.startsWith(".");
      if (!showHidden && isHidden) {
        continue;
      }

      const entryFullPath = path.join(resolved.fullPath, dirent.name);
      let stat;
      try {
        stat = fs.statSync(entryFullPath);
      } catch (_err) {
        // Skip broken symlinks or unreadable entries cleanly.
        continue;
      }

      const isDir = stat.isDirectory();
      const entryRelPath = resolved.relativePath
        ? resolved.relativePath + "/" + dirent.name
        : dirent.name;

      if (isDir) {
        foldersCount += 1;
      } else {
        filesCount += 1;
      }

      entries.push({
        name: dirent.name,
        path: entryRelPath,
        type: isDir ? "directory" : "file",
        size: isDir ? 0 : stat.size,
        modified_at: stat.mtime ? stat.mtime.toISOString() : null,
        extension: isDir ? "" : path.extname(dirent.name).toLowerCase(),
        is_hidden: isHidden,
        has_children: isDir ? hasSubdirectories(entryFullPath, showHidden) : false,
      });
    }

    entries.sort(function (a, b) {
      if (a.type !== b.type) {
        return a.type === "directory" ? -1 : 1;
      }
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });

    let parentPath = null;
    if (resolved.relativePath) {
      const parts = resolved.relativePath.split("/");
      parts.pop();
      parentPath = parts.join("/");
    }

    return {
      statusCode: 200,
      root: {
        id: resolved.root.id,
        label: resolved.root.label,
        path: resolved.root.path,
      },
      path: resolved.relativePath,
      display_path: resolved.displayPath,
      parent_path: parentPath,
      breadcrumbs: buildBreadcrumbs(resolved.root, resolved.relativePath),
      counts: {
        folders: foldersCount,
        files: filesCount,
        total: entries.length,
      },
      entries: entries,
    };
  }

  function getTreeChildren(params) {
    const listed = listDirectory(params);
    if (listed.statusCode !== 200) {
      return listed;
    }

    const children = listed.entries
      .filter(function (entry) {
        return entry.type === "directory";
      })
      .map(function (dir) {
        return {
          name: dir.name,
          path: dir.path,
          is_hidden: dir.is_hidden,
          has_children: dir.has_children,
        };
      });

    return {
      statusCode: 200,
      root: listed.root,
      path: listed.path,
      children: children,
    };
  }

  function createFolder(params) {
    const opts = params || {};
    const nameCheck = validateEntryName(opts.name);
    if (!nameCheck.valid) {
      return { statusCode: 400, ok: false, error: nameCheck.error };
    }

    const parentResolved = resolveStoragePath(opts.rootId, opts.parentPath);
    if (!parentResolved.valid) {
      return { statusCode: parentResolved.statusCode, ok: false, error: parentResolved.error };
    }

    if (!fs.existsSync(parentResolved.fullPath) || !fs.statSync(parentResolved.fullPath).isDirectory()) {
      return { statusCode: 404, ok: false, error: "Parent directory not found" };
    }

    const nextRelPath = parentResolved.relativePath
      ? parentResolved.relativePath + "/" + nameCheck.name
      : nameCheck.name;
    const targetResolved = resolveStoragePath(parentResolved.root.id, nextRelPath);

    if (!targetResolved.valid) {
      return { statusCode: targetResolved.statusCode, ok: false, error: targetResolved.error };
    }

    if (fs.existsSync(targetResolved.fullPath)) {
      return { statusCode: 409, ok: false, error: "A file or folder with that name already exists" };
    }

    try {
      fs.mkdirSync(targetResolved.fullPath);
    } catch (err) {
      return { statusCode: 500, ok: false, error: "Failed to create folder: " + err.message };
    }

    return {
      statusCode: 200,
      ok: true,
      entry: {
        name: nameCheck.name,
        path: targetResolved.relativePath,
        type: "directory",
        has_children: false,
      },
    };
  }

  function renameEntry(params) {
    const opts = params || {};
    const sourceResolved = resolveStoragePath(opts.rootId, opts.relativePath);
    if (!sourceResolved.valid) {
      return { statusCode: sourceResolved.statusCode, ok: false, error: sourceResolved.error };
    }

    if (!sourceResolved.relativePath) {
      return { statusCode: 400, ok: false, error: "Cannot rename storage root" };
    }

    const nameCheck = validateEntryName(opts.newName);
    if (!nameCheck.valid) {
      return { statusCode: 400, ok: false, error: nameCheck.error };
    }

    if (!fs.existsSync(sourceResolved.fullPath)) {
      return { statusCode: 404, ok: false, error: "Item not found" };
    }

    const parts = sourceResolved.relativePath.split("/");
    parts.pop();
    const parentRel = parts.join("/");
    const nextRelPath = parentRel ? parentRel + "/" + nameCheck.name : nameCheck.name;
    const targetResolved = resolveStoragePath(sourceResolved.root.id, nextRelPath);

    if (!targetResolved.valid) {
      return { statusCode: targetResolved.statusCode, ok: false, error: targetResolved.error };
    }

    if (sourceResolved.fullPath === targetResolved.fullPath) {
      return {
        statusCode: 200,
        ok: true,
        old_path: sourceResolved.relativePath,
        new_path: targetResolved.relativePath,
        name: nameCheck.name,
      };
    }

    if (fs.existsSync(targetResolved.fullPath)) {
      return { statusCode: 409, ok: false, error: "An item with that name already exists" };
    }

    try {
      fs.renameSync(sourceResolved.fullPath, targetResolved.fullPath);
    } catch (err) {
      return { statusCode: 500, ok: false, error: "Failed to rename item: " + err.message };
    }

    return {
      statusCode: 200,
      ok: true,
      old_path: sourceResolved.relativePath,
      new_path: targetResolved.relativePath,
      name: nameCheck.name,
    };
  }

  function deleteEntry(params) {
    const opts = params || {};
    const resolved = resolveStoragePath(opts.rootId, opts.relativePath);
    if (!resolved.valid) {
      return { statusCode: resolved.statusCode, ok: false, error: resolved.error };
    }

    if (!resolved.relativePath) {
      return { statusCode: 400, ok: false, error: "Cannot delete storage root" };
    }

    if (!fs.existsSync(resolved.fullPath)) {
      return { statusCode: 404, ok: false, error: "Item not found" };
    }

    try {
      const stat = fs.lstatSync(resolved.fullPath);
      if (stat.isDirectory()) {
        fs.rmSync(resolved.fullPath, { recursive: true, force: true });
      } else {
        fs.unlinkSync(resolved.fullPath);
      }
    } catch (err) {
      return { statusCode: 500, ok: false, error: "Failed to delete item: " + err.message };
    }

    return {
      statusCode: 200,
      ok: true,
      deleted_path: resolved.relativePath,
    };
  }

  function resolveDownloadFile(params) {
    const opts = params || {};
    const resolved = resolveStoragePath(opts.rootId, opts.relativePath);
    if (!resolved.valid) {
      return { statusCode: resolved.statusCode, error: resolved.error };
    }

    if (!resolved.relativePath) {
      return { statusCode: 400, error: "Cannot download a directory root" };
    }

    if (!fs.existsSync(resolved.fullPath)) {
      return { statusCode: 404, error: "File not found" };
    }

    const stat = fs.statSync(resolved.fullPath);
    if (stat.isDirectory()) {
      return { statusCode: 400, error: "Cannot download a directory" };
    }

    return {
      statusCode: 200,
      fullPath: resolved.fullPath,
      filename: path.basename(resolved.fullPath),
      size: stat.size,
    };
  }

  function processUploadedFiles(params) {
    const opts = params || {};
    const files = Array.isArray(opts.files) ? opts.files : [];
    const extractZip = opts.extractZip !== undefined ? Boolean(opts.extractZip) : true;

    if (files.length === 0) {
      return { statusCode: 400, ok: false, error: "No file to upload" };
    }

    const resolved = resolveStoragePath(opts.rootId, opts.destPath);
    if (!resolved.valid) {
      return { statusCode: resolved.statusCode, ok: false, error: resolved.error };
    }

    const uploaded = [];
    let extractedCount = 0;

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const safeName = path.basename(file.originalname || file.filename || "file");
      const isZip =
        file.mimetype === "application/zip" ||
        file.mimetype === "application/x-zip-compressed" ||
        safeName.toLowerCase().endsWith(".zip");

      if (extractZip && isZip) {
        try {
          extractZipSafely(file.path, file.destination, resolved.root.path);
          if (fs.existsSync(file.path)) {
            fs.unlinkSync(file.path);
          }
          extractedCount += 1;
          uploaded.push({ filename: safeName, size: file.size || 0, extracted: true });
        } catch (err) {
          if (fs.existsSync(file.path)) {
            try {
              fs.unlinkSync(file.path);
            } catch (_unlinkErr) {
              // Ignore cleanup failure.
            }
          }
          const isAccessErr = err && typeof err.message === "string" && err.message.startsWith("Access Denied");
          return {
            statusCode: isAccessErr ? 403 : 500,
            ok: false,
            error: isAccessErr ? err.message : "Failed to extract zip: " + err.message,
          };
        }
      } else {
        uploaded.push({ filename: safeName, size: file.size || 0, extracted: false });
      }
    }

    let message;
    if (uploaded.length === 1) {
      message = uploaded[0].extracted
        ? "Extracted " + uploaded[0].filename + " to " + resolved.displayPath
        : "Uploaded " + uploaded[0].filename + " to " + resolved.displayPath;
    } else {
      message =
        "Uploaded " +
        uploaded.length +
        " files" +
        (extractedCount > 0 ? " (" + extractedCount + " archive(s) extracted)" : "") +
        " to " +
        resolved.displayPath;
    }

    return {
      statusCode: 200,
      ok: true,
      message: message,
      destination: resolved.relativePath,
      display_destination: resolved.displayPath,
      uploaded: uploaded,
    };
  }

  return {
    listRoots: listRoots,
    resolveStoragePath: resolveStoragePath,
    listDirectory: listDirectory,
    getTreeChildren: getTreeChildren,
    createFolder: createFolder,
    renameEntry: renameEntry,
    deleteEntry: deleteEntry,
    resolveDownloadFile: resolveDownloadFile,
    processUploadedFiles: processUploadedFiles,
  };
}

module.exports = {
  getDefaultRoots: getDefaultRoots,
  normalizeRelativePath: normalizeRelativePath,
  validateEntryName: validateEntryName,
  extractZipSafely: extractZipSafely,
  hasSubdirectories: hasSubdirectories,
  createStorageManager: createStorageManager,
};
