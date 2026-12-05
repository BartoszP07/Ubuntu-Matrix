// Storage Explorer DOM Elements
const storage_root_select = document.getElementById("storage-root-select");
const storage_refresh_btn = document.getElementById("storage-refresh-btn");
const storage_show_hidden = document.getElementById("storage-show-hidden");
const storage_tree_list = document.getElementById("storage-tree-list");

const storage_up_btn = document.getElementById("storage-up-btn");
const storage_breadcrumbs = document.getElementById("storage-breadcrumbs");
const storage_filter_input = document.getElementById("storage-filter-input");
const storage_new_folder_btn = document.getElementById("storage-new-folder-btn");
const storage_toggle_upload_btn = document.getElementById("storage-toggle-upload-btn");

const storage_mkdir_bar = document.getElementById("storage-mkdir-bar");
const storage_mkdir_input = document.getElementById("storage-mkdir-input");
const storage_mkdir_confirm_btn = document.getElementById("storage-mkdir-confirm-btn");
const storage_mkdir_cancel_btn = document.getElementById("storage-mkdir-cancel-btn");

const storage_upload_panel = document.getElementById("storage-upload-panel");
const storage_upload_dest_label = document.getElementById("storage-upload-dest-label");
const storage_extract_zip = document.getElementById("storage-extract-zip");
const storage_dropzone = document.getElementById("storage-dropzone");
const file_input = document.getElementById("file-input");
const destination_input = document.getElementById("destination-path");
const progress_bar = document.getElementById("upload-progress");
const status_text = document.getElementById("status-message");
const send_file_btn = document.getElementById("send-server-btn");
const file_chosen_txt = document.getElementById("file-chosen-txt");

const storage_action_feedback = document.getElementById("storage-action-feedback");
const storage_counts_text = document.getElementById("storage-counts-text");
const storage_entries_list = document.getElementById("storage-entries-list");
const storage_section_el = document.getElementById("storage-section");

// Explorer State
let storage_initialized = false;
let storage_roots = [];
let current_root_id = "home";
let current_storage_path = "";
let current_display_path = "~/";
let current_parent_path = null;
let current_breadcrumbs = [];
let current_entries = [];
let show_hidden_entries = false;
let expanded_tree_paths = new Set([""]);
let tree_children_cache = new Map();
let renaming_entry_path = null;
let pending_delete_entry_path = null;
let pending_upload_files = [];

// Event Listeners
if (storage_refresh_btn) {
    storage_refresh_btn.addEventListener("click", async function () {
        tree_children_cache.clear();
        await RefreshCurrentDirectory();
    });
}

if (storage_root_select) {
    storage_root_select.addEventListener("change", async function () {
        current_root_id = storage_root_select.value || "home";
        current_storage_path = "";
        expanded_tree_paths = new Set([""]);
        tree_children_cache.clear();
        renaming_entry_path = null;
        pending_delete_entry_path = null;
        SetStorageFeedback("", "");
        await RefreshCurrentDirectory();
    });
}

if (storage_show_hidden) {
    storage_show_hidden.addEventListener("change", async function () {
        show_hidden_entries = Boolean(storage_show_hidden.checked);
        tree_children_cache.clear();
        await RefreshCurrentDirectory();
    });
}

if (storage_up_btn) {
    storage_up_btn.addEventListener("click", async function () {
        if (current_parent_path !== null && current_parent_path !== undefined) {
            await NavigateToDirectory(current_parent_path);
        }
    });
}

if (storage_filter_input) {
    storage_filter_input.addEventListener("input", function () {
        RenderEntriesList();
    });
}

if (storage_new_folder_btn) {
    storage_new_folder_btn.addEventListener("click", function () {
        if (!storage_mkdir_bar) {
            return;
        }
        storage_mkdir_bar.hidden = !storage_mkdir_bar.hidden;
        if (!storage_mkdir_bar.hidden && storage_mkdir_input) {
            storage_mkdir_input.value = "";
            storage_mkdir_input.focus();
        }
    });
}

if (storage_mkdir_cancel_btn) {
    storage_mkdir_cancel_btn.addEventListener("click", function () {
        if (storage_mkdir_bar) {
            storage_mkdir_bar.hidden = true;
        }
        if (storage_mkdir_input) {
            storage_mkdir_input.value = "";
        }
    });
}

if (storage_mkdir_confirm_btn) {
    storage_mkdir_confirm_btn.addEventListener("click", async function () {
        await CreateNewFolder();
    });
}

if (storage_mkdir_input) {
    storage_mkdir_input.addEventListener("keydown", async function (event) {
        if (event.key === "Enter") {
            await CreateNewFolder();
        }
    });
}

if (storage_toggle_upload_btn) {
    storage_toggle_upload_btn.addEventListener("click", function () {
        if (!storage_upload_panel) {
            return;
        }
        storage_upload_panel.hidden = !storage_upload_panel.hidden;
        storage_toggle_upload_btn.textContent = storage_upload_panel.hidden ? "Upload Here" : "Hide Upload";
    });
}

send_file_btn.addEventListener("click", uploadArchive);

file_input.addEventListener("change", function () {
    if (file_input.files && file_input.files.length > 0) {
        SetPendingUploadFiles(Array.from(file_input.files));
    }
});

if (storage_dropzone) {
    storage_dropzone.addEventListener("dragover", function (event) {
        event.preventDefault();
        storage_dropzone.classList.add("drag-over");
    });

    storage_dropzone.addEventListener("dragleave", function () {
        storage_dropzone.classList.remove("drag-over");
    });

    storage_dropzone.addEventListener("drop", function (event) {
        event.preventDefault();
        storage_dropzone.classList.remove("drag-over");
        if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length > 0) {
            SetPendingUploadFiles(Array.from(event.dataTransfer.files));
        }
    });
}

if (storage_section_el) {
    storage_section_el.addEventListener("dragover", function (event) {
        if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files")) {
            event.preventDefault();
            if (storage_upload_panel && storage_upload_panel.hidden) {
                storage_upload_panel.hidden = false;
                if (storage_toggle_upload_btn) {
                    storage_toggle_upload_btn.textContent = "Hide Upload";
                }
            }
        }
    });
}

// Helpers
function SetStorageFeedback(message, level) {
    if (!storage_action_feedback) {
        return;
    }
    storage_action_feedback.classList.remove("success", "warning", "error");
    if (level) {
        storage_action_feedback.classList.add(level);
    }
    storage_action_feedback.textContent = message || "";
}

function SetPendingUploadFiles(filesArray) {
    pending_upload_files = Array.isArray(filesArray) ? filesArray : [];
    progress_bar.value = 0;
    status_text.textContent = "";

    if (pending_upload_files.length === 0) {
        file_chosen_txt.textContent = "No files chosen";
    } else if (pending_upload_files.length === 1) {
        file_chosen_txt.textContent = pending_upload_files[0].name;
    } else {
        file_chosen_txt.textContent = `${pending_upload_files.length} files selected (${pending_upload_files.map((f) => f.name).join(", ")})`;
    }
}

function FormatBytes(bytes) {
    if (bytes === undefined || bytes === null || isNaN(bytes)) {
        return "--";
    }
    if (bytes === 0) {
        return "0 B";
    }
    const units = ["B", "KB", "MB", "GB", "TB"];
    let val = Number(bytes);
    let unitIndex = 0;
    while (val >= 1024 && unitIndex < units.length - 1) {
        val /= 1024;
        unitIndex += 1;
    }
    const decimals = unitIndex === 0 ? 0 : 1;
    return `${val.toFixed(decimals)} ${units[unitIndex]}`;
}

function FormatShortDate(isoStr) {
    if (!isoStr) {
        return "--";
    }
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) {
        return "--";
    }
    return d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
    });
}

function SyncDestinationFields() {
    if (destination_input) {
        destination_input.value = current_storage_path;
        destination_input.placeholder = current_root_id === "home" ? "~/" : "/";
    }
    if (storage_upload_dest_label) {
        storage_upload_dest_label.textContent = current_display_path || "~/";
    }
}

// Initialization & Navigation
async function InitStorageExplorer() {
    if (!storage_initialized) {
        await LoadStorageRoots();
        storage_initialized = true;
    }
    await RefreshCurrentDirectory();
}

async function LoadStorageRoots() {
    try {
        const res = await fetch("/api/storage/roots");
        if (!res.ok) {
            return;
        }
        const data = await res.json();
        storage_roots = Array.isArray(data.roots) ? data.roots : [];

        if (storage_root_select) {
            while (storage_root_select.firstChild) {
                storage_root_select.removeChild(storage_root_select.firstChild);
            }
            for (let i = 0; i < storage_roots.length; i += 1) {
                const root = storage_roots[i];
                const opt = document.createElement("option");
                opt.value = root.id;
                opt.textContent = root.label;
                storage_root_select.appendChild(opt);
            }
            if (storage_roots.length > 0) {
                const hasCurrent = storage_roots.some((r) => r.id === current_root_id);
                if (!hasCurrent) {
                    current_root_id = storage_roots[0].id;
                }
                storage_root_select.value = current_root_id;
            }
        }
    } catch (_err) {
        SetStorageFeedback("Failed to load storage roots.", "error");
    }
}

async function EnsureAncestorTreeLoaded(targetPath) {
    const segments = targetPath ? targetPath.split("/").filter(Boolean) : [];
    const ancestors = [""];
    let acc = "";
    for (let i = 0; i < segments.length; i += 1) {
        acc = acc ? acc + "/" + segments[i] : segments[i];
        ancestors.push(acc);
    }

    for (let i = 0; i < ancestors.length; i += 1) {
        expanded_tree_paths.add(ancestors[i]);
    }

    const toFetch = ancestors.filter(function (ancestorPath) {
        return !tree_children_cache.has(ancestorPath);
    });

    await Promise.all(
        toFetch.map(function (ancestorPath) {
            return FetchTreeChildren(ancestorPath);
        })
    );
}

async function FetchTreeChildren(dirPath) {
    try {
        const url =
            `/api/storage/tree?root=${encodeURIComponent(current_root_id)}` +
            `&path=${encodeURIComponent(dirPath || "")}` +
            `&show_hidden=${show_hidden_entries ? "true" : "false"}`;
        const res = await fetch(url);
        if (!res.ok) {
            return [];
        }
        const data = await res.json();
        const children = Array.isArray(data.children) ? data.children : [];
        tree_children_cache.set(dirPath || "", children);
        return children;
    } catch (_err) {
        return [];
    }
}

async function NavigateToDirectory(relativePath) {
    current_storage_path = relativePath || "";
    renaming_entry_path = null;
    pending_delete_entry_path = null;
    SetStorageFeedback("", "");
    await RefreshCurrentDirectory();
}

async function RefreshCurrentDirectory() {
    try {
        const url =
            `/api/storage/list?root=${encodeURIComponent(current_root_id)}` +
            `&path=${encodeURIComponent(current_storage_path || "")}` +
            `&show_hidden=${show_hidden_entries ? "true" : "false"}`;
        const res = await fetch(url);
        const data = await res.json();

        if (!res.ok) {
            SetStorageFeedback(data.error || "Failed to load directory", "error");
            return;
        }

        current_storage_path = data.path || "";
        current_display_path = data.display_path || "~/";
        current_parent_path = data.parent_path;
        current_breadcrumbs = Array.isArray(data.breadcrumbs) ? data.breadcrumbs : [];
        current_entries = Array.isArray(data.entries) ? data.entries : [];

        // Keep tree cache synced for the current directory's subdirectories
        const dirChildren = current_entries
            .filter(function (entry) { return entry.type === "directory"; })
            .map(function (dir) {
                return {
                    name: dir.name,
                    path: dir.path,
                    is_hidden: dir.is_hidden,
                    has_children: dir.has_children,
                };
            });
        tree_children_cache.set(current_storage_path, dirChildren);

        await EnsureAncestorTreeLoaded(current_storage_path);

        SyncDestinationFields();
        RenderBreadcrumbs();
        RenderDirectoryTree();
        RenderCounts(data.counts);
        RenderEntriesList();

        if (storage_up_btn) {
            storage_up_btn.disabled = current_parent_path === null || current_parent_path === undefined;
        }
    } catch (_err) {
        SetStorageFeedback("Network error loading directory.", "error");
    }
}

// Rendering
function RenderBreadcrumbs() {
    if (!storage_breadcrumbs) {
        return;
    }
    while (storage_breadcrumbs.firstChild) {
        storage_breadcrumbs.removeChild(storage_breadcrumbs.firstChild);
    }

    for (let i = 0; i < current_breadcrumbs.length; i += 1) {
        const crumb = current_breadcrumbs[i];
        if (i > 0) {
            const sep = document.createElement("span");
            sep.className = "storage-crumb-sep";
            sep.textContent = "/";
            storage_breadcrumbs.appendChild(sep);
        }

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "storage-crumb-btn";
        if (i === current_breadcrumbs.length - 1) {
            btn.classList.add("current");
        }
        btn.textContent = crumb.name;
        btn.addEventListener("click", function () {
            NavigateToDirectory(crumb.path);
        });
        storage_breadcrumbs.appendChild(btn);
    }
}

function RenderDirectoryTree() {
    if (!storage_tree_list) {
        return;
    }
    while (storage_tree_list.firstChild) {
        storage_tree_list.removeChild(storage_tree_list.firstChild);
    }

    const activeRoot = storage_roots.find((r) => r.id === current_root_id) || { id: current_root_id, label: "Root" };
    RenderTreeNodeRecursive(activeRoot.label, "", true, 0);
}

function RenderTreeNodeRecursive(labelText, nodePath, hasChildren, depth) {
    const row = document.createElement("div");
    row.className = "storage-tree-node";
    if (nodePath === current_storage_path) {
        row.classList.add("active");
    }
    row.style.paddingLeft = `${0.45 + depth * 0.9}rem`;
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-selected", nodePath === current_storage_path ? "true" : "false");

    const isExpanded = expanded_tree_paths.has(nodePath);

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "storage-tree-toggle";
    if (!hasChildren) {
        toggleBtn.disabled = true;
        toggleBtn.textContent = "·";
    } else {
        toggleBtn.textContent = isExpanded ? "▾" : "▸";
        toggleBtn.setAttribute("aria-label", (isExpanded ? "Collapse " : "Expand ") + labelText);
        toggleBtn.addEventListener("click", async function (event) {
            event.stopPropagation();
            if (expanded_tree_paths.has(nodePath)) {
                expanded_tree_paths.delete(nodePath);
                RenderDirectoryTree();
            } else {
                expanded_tree_paths.add(nodePath);
                if (!tree_children_cache.has(nodePath)) {
                    await FetchTreeChildren(nodePath);
                }
                RenderDirectoryTree();
            }
        });
    }

    const labelBtn = document.createElement("button");
    labelBtn.type = "button";
    labelBtn.className = "storage-tree-label";
    labelBtn.textContent = labelText;
    labelBtn.title = nodePath || labelText;
    labelBtn.addEventListener("click", async function () {
        await NavigateToDirectory(nodePath);
    });

    row.appendChild(toggleBtn);
    row.appendChild(labelBtn);
    storage_tree_list.appendChild(row);

    if (isExpanded) {
        const children = tree_children_cache.get(nodePath) || [];
        for (let i = 0; i < children.length; i += 1) {
            const child = children[i];
            RenderTreeNodeRecursive(child.name, child.path, child.has_children, depth + 1);
        }
    }
}

function RenderCounts(counts) {
    if (!storage_counts_text) {
        return;
    }
    const c = counts || { folders: 0, files: 0, total: 0 };
    storage_counts_text.textContent = `${c.folders} folder(s) · ${c.files} file(s)`;
}

function RenderEntriesList() {
    if (!storage_entries_list) {
        return;
    }
    while (storage_entries_list.firstChild) {
        storage_entries_list.removeChild(storage_entries_list.firstChild);
    }

    const filterTerm = storage_filter_input ? storage_filter_input.value.trim().toLowerCase() : "";
    const visible = current_entries.filter(function (entry) {
        if (!filterTerm) {
            return true;
        }
        return entry.name.toLowerCase().includes(filterTerm);
    });

    if (visible.length === 0) {
        const empty = document.createElement("div");
        empty.className = "storage-empty";
        empty.textContent = filterTerm
            ? "No files or folders match your filter."
            : "This folder is empty.";
        storage_entries_list.appendChild(empty);
        return;
    }

    for (let i = 0; i < visible.length; i += 1) {
        storage_entries_list.appendChild(CreateEntryRow(visible[i]));
    }
}

function CreateEntryRow(entry) {
    const row = document.createElement("div");
    row.className = "storage-entry-row";

    const isDir = entry.type === "directory";
    const isRenaming = renaming_entry_path === entry.path;
    const isConfirmingDelete = pending_delete_entry_path === entry.path;

    if (isRenaming) {
        const renameWrap = document.createElement("div");
        renameWrap.className = "storage-rename-inline";

        const input = document.createElement("input");
        input.type = "text";
        input.className = "text-input storage-rename-input";
        input.value = entry.name;

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "storage-btn storage-btn-primary storage-btn-sm";
        saveBtn.textContent = "Save";
        saveBtn.addEventListener("click", async function () {
            await CommitRename(entry.path, input.value);
        });

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "storage-btn storage-btn-secondary storage-btn-sm";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", function () {
            renaming_entry_path = null;
            RenderEntriesList();
        });

        input.addEventListener("keydown", async function (event) {
            if (event.key === "Enter") {
                await CommitRename(entry.path, input.value);
            } else if (event.key === "Escape") {
                renaming_entry_path = null;
                RenderEntriesList();
            }
        });

        renameWrap.appendChild(input);
        renameWrap.appendChild(saveBtn);
        renameWrap.appendChild(cancelBtn);
        row.appendChild(renameWrap);
        setTimeout(function () { input.focus(); input.select(); }, 0);
        return row;
    }

    const main = document.createElement("div");
    main.className = "storage-entry-main";

    const badge = document.createElement("span");
    badge.className = "storage-entry-badge " + (isDir ? "dir" : "file");
    badge.textContent = isDir ? "DIR" : (entry.extension ? entry.extension.slice(1).toUpperCase().slice(0, 6) : "FILE");

    const nameBtn = document.createElement("button");
    nameBtn.type = "button";
    nameBtn.className = "storage-entry-name-btn" + (isDir ? " is-dir" : "");
    nameBtn.textContent = entry.name;
    if (isDir) {
        nameBtn.addEventListener("click", async function () {
            await NavigateToDirectory(entry.path);
        });
    }

    main.appendChild(badge);
    main.appendChild(nameBtn);

    const meta = document.createElement("div");
    meta.className = "storage-entry-meta";
    const sizeSpan = document.createElement("span");
    sizeSpan.textContent = isDir ? "--" : FormatBytes(entry.size);
    const dateSpan = document.createElement("span");
    dateSpan.textContent = FormatShortDate(entry.modified_at);
    meta.appendChild(sizeSpan);
    meta.appendChild(dateSpan);

    const actions = document.createElement("div");
    actions.className = "storage-entry-actions";

    if (isDir) {
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "storage-btn storage-btn-secondary storage-btn-sm";
        openBtn.textContent = "Open";
        openBtn.addEventListener("click", async function () {
            await NavigateToDirectory(entry.path);
        });
        actions.appendChild(openBtn);
    } else {
        const downloadLink = document.createElement("a");
        downloadLink.href =
            `/api/storage/download?root=${encodeURIComponent(current_root_id)}` +
            `&path=${encodeURIComponent(entry.path)}`;
        downloadLink.className = "storage-btn storage-btn-secondary storage-btn-sm";
        downloadLink.textContent = "Download";
        actions.appendChild(downloadLink);
    }

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "storage-btn storage-btn-secondary storage-btn-sm";
    renameBtn.textContent = "Rename";
    renameBtn.addEventListener("click", function () {
        renaming_entry_path = entry.path;
        pending_delete_entry_path = null;
        RenderEntriesList();
    });
    actions.appendChild(renameBtn);

    if (isConfirmingDelete) {
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "storage-btn storage-btn-danger storage-btn-sm";
        confirmBtn.textContent = "Confirm";
        confirmBtn.addEventListener("click", async function () {
            await CommitDelete(entry.path);
        });

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "storage-btn storage-btn-secondary storage-btn-sm";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", function () {
            pending_delete_entry_path = null;
            RenderEntriesList();
        });

        actions.appendChild(confirmBtn);
        actions.appendChild(cancelBtn);
    } else {
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "storage-btn storage-btn-danger storage-btn-sm";
        deleteBtn.textContent = "Delete";
        deleteBtn.addEventListener("click", function () {
            pending_delete_entry_path = entry.path;
            renaming_entry_path = null;
            RenderEntriesList();
        });
        actions.appendChild(deleteBtn);
    }

    row.appendChild(main);
    row.appendChild(meta);
    row.appendChild(actions);
    return row;
}

// CRUD Actions
async function CreateNewFolder() {
    const folderName = storage_mkdir_input ? storage_mkdir_input.value.trim() : "";
    if (!folderName) {
        SetStorageFeedback("Enter a folder name.", "error");
        return;
    }

    try {
        const res = await fetch("/api/storage/mkdir", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                root: current_root_id,
                parent_path: current_storage_path,
                name: folderName,
            }),
        });
        const data = await res.json();

        if (!res.ok) {
            SetStorageFeedback(data.error || "Failed to create folder", "error");
            return;
        }

        if (storage_mkdir_bar) {
            storage_mkdir_bar.hidden = true;
        }
        if (storage_mkdir_input) {
            storage_mkdir_input.value = "";
        }
        tree_children_cache.delete(current_storage_path);
        await RefreshCurrentDirectory();
        SetStorageFeedback(`Created folder "${folderName}".`, "success");
    } catch (_err) {
        SetStorageFeedback("Network error creating folder.", "error");
    }
}

async function CommitRename(entryPath, newName) {
    const trimmed = String(newName || "").trim();
    if (!trimmed) {
        SetStorageFeedback("Name cannot be empty.", "error");
        return;
    }

    try {
        const res = await fetch("/api/storage/rename", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                root: current_root_id,
                path: entryPath,
                new_name: trimmed,
            }),
        });
        const data = await res.json();

        if (!res.ok) {
            SetStorageFeedback(data.error || "Failed to rename item", "error");
            return;
        }

        renaming_entry_path = null;
        tree_children_cache.clear();
        await RefreshCurrentDirectory();
        SetStorageFeedback(`Renamed to "${trimmed}".`, "success");
    } catch (_err) {
        SetStorageFeedback("Network error renaming item.", "error");
    }
}

async function CommitDelete(entryPath) {
    try {
        const res = await fetch("/api/storage/delete", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                root: current_root_id,
                path: entryPath,
            }),
        });
        const data = await res.json();

        if (!res.ok) {
            SetStorageFeedback(data.error || "Failed to delete item", "error");
            return;
        }

        pending_delete_entry_path = null;
        tree_children_cache.clear();
        await RefreshCurrentDirectory();
        SetStorageFeedback("Item deleted.", "success");
    } catch (_err) {
        SetStorageFeedback("Network error deleting item.", "error");
    }
}

// Upload Action
function uploadArchive() {
    if (pending_upload_files.length === 0) {
        status_text.textContent = "Please select or drop at least one file first.";
        return;
    }

    const destination = destination_input.value.trim();
    const extractZip = storage_extract_zip ? Boolean(storage_extract_zip.checked) : true;
    const form_data = new FormData();

    for (let i = 0; i < pending_upload_files.length; i += 1) {
        form_data.append("files", pending_upload_files[i]);
    }

    const target_url =
        `/api/upload?root=${encodeURIComponent(current_root_id)}` +
        `&dest=${encodeURIComponent(destination)}` +
        `&extract_zip=${extractZip ? "true" : "false"}`;

    const xhr = new XMLHttpRequest();

    progress_bar.style.display = "flex";
    progress_bar.value = 0;
    status_text.textContent = "Uploading...";
    send_file_btn.disabled = true;

    xhr.upload.addEventListener("progress", function (event) {
        if (event.lengthComputable) {
            const percent_complete = Math.round((event.loaded / event.total) * 100);
            progress_bar.value = percent_complete;
            status_text.textContent = `Uploading... ${percent_complete}%`;
        }
    });

    xhr.onload = async function () {
        send_file_btn.disabled = false;
        let parsed = null;
        try {
            parsed = JSON.parse(xhr.responseText);
        } catch (_err) {
            parsed = null;
        }

        if (xhr.status === 200) {
            status_text.textContent = (parsed && parsed.message) || "Upload successful!";
            file_input.value = "";
            pending_upload_files = [];
            file_chosen_txt.textContent = "No files chosen";
            tree_children_cache.clear();
            await RefreshCurrentDirectory();
        } else {
            const error_msg = (parsed && parsed.error) || "Upload failed.";
            status_text.textContent = `Error: ${error_msg}`;
        }
    };

    xhr.onerror = function () {
        send_file_btn.disabled = false;
        status_text.textContent = "Network error. Make sure the server is running and reachable.";
    };

    xhr.open("POST", target_url, true);
    xhr.send(form_data);
}
