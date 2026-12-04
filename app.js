const form = document.querySelector("form");
const field = document.querySelector("#task");
const add = form.querySelector("button");
const list = document.querySelector("#tasks");
const status = document.querySelector("#status");
const search = document.querySelector("#search");
const clearSearch = document.querySelector("#clear-search");
const searchEmpty = document.querySelector("#search-empty");
const completedToggle = document.querySelector("#completed-toggle");
const undoBar = document.querySelector("#undo-bar");
const undoMessage = document.querySelector("#undo-message");
const undoButton = document.querySelector("#undo");
const backupToggle = document.querySelector("#backup-toggle");
const backupActions = document.querySelector("#backup-actions");
const exportButton = document.querySelector("#export");
const importButton = document.querySelector("#import");
const backupFile = document.querySelector("#backup-file");
let showCompleted = false;
let undoEntry;
let undoTimer;
let closeOpenRow;
let db;
let saving = false;
const expanded = new Set();

function filterTasks() {
  const query = search.value.trim().toLocaleLowerCase();
  function matches(row) {
    const branch = row.querySelector(":scope > .task-branch");
    const children = branch?.firstElementChild;
    const descendantMatches = children ? [...children.children].map(matches).some(Boolean) : false;
    const titleMatches = row.dataset.title.toLocaleLowerCase().includes(query);
    if (children) {
      branch.hidden = !expanded.has(Number(row.dataset.id)) && !(query && descendantMatches);
      row.querySelector(".task-fold").setAttribute("aria-expanded", String(!branch.hidden));
    }
    row.hidden = (!titleMatches && !descendantMatches) ||
      (!query && !showCompleted && row.dataset.done === "1");
    return !row.hidden;
  }
  const hasMatch = [...list.children].map(matches).some(Boolean);
  const count = list.querySelectorAll('li[data-done="1"]').length;
  completedToggle.hidden = !count || Boolean(query);
  completedToggle.textContent = showCompleted ? `Hide completed (${count})` : `Completed (${count})`;
  completedToggle.setAttribute("aria-expanded", String(showCompleted));
  clearSearch.hidden = search.value === "";
  searchEmpty.hidden = !db || !query || hasMatch;
}

clearSearch.onclick = () => {
  search.value = "";
  filterTasks();
  search.focus();
};
search.oninput = filterTasks;
completedToggle.onclick = () => {
  showCompleted = !showCompleted;
  filterTasks();
};

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tree-do", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("tasks", { keyPath: "id", autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function runTransaction(mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("tasks", mode);
    const request = operation(transaction.objectStore("tasks"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function enableSwipe(row, content, options, actions, complete, remove) {
  let start;
  let suppressClick = false;

  function reveal(open) {
    if (open && closeOpenRow !== close) closeOpenRow?.();
    row.classList.toggle("actions-open", open);
    options.setAttribute("aria-expanded", String(open));
    actions.inert = !open;
    actions.setAttribute("aria-hidden", String(!open));
    if (open) closeOpenRow = close;
    else if (closeOpenRow === close) closeOpenRow = undefined;
  }

  function close() {
    reveal(false);
  }

  options.onclick = () => {
    const open = actions.inert;
    reveal(open);
    if (open) complete.focus();
  };
  actions.parentElement.addEventListener("keydown", event => {
    if (event.key === "Escape" && !actions.inert) {
      close();
      options.focus();
    }
  });
  const deleteThreshold = () => Math.max(112, content.offsetWidth * 0.6);

  function clearDrag() {
    start = undefined;
    content.classList.remove("dragging", "delete-armed");
    content.style.removeProperty("--drag-offset");
  }

  content.addEventListener("pointerdown", event => {
    suppressClick = false;
    if (event.isPrimary && event.pointerType !== "mouse") {
      start = { id: event.pointerId, x: event.clientX, y: event.clientY,
        offset: actions.inert ? 0 : actions.offsetWidth, dragging: false };
    }
  });
  content.addEventListener("pointermove", event => {
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.dragging) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      start.dragging = true;
      content.classList.add("dragging");
    }
    const armed = start.offset - dx >= deleteThreshold();
    content.classList.toggle("delete-armed", armed);
    const offset = Math.max(-content.offsetWidth, Math.min(24, dx - start.offset));
    content.style.setProperty("--drag-offset", offset + "px");
  });

  content.addEventListener("pointercancel", clearDrag);
  content.addEventListener("pointerup", event => {
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const wasDragging = start.dragging;
    const shouldDelete = dx < 0 && start.offset - dx >= deleteThreshold();
    clearDrag();
    if (Math.abs(dx) < 32 || Math.abs(dx) < Math.abs(dy) * 1.5) {
      suppressClick = wasDragging;
      return;
    }
    suppressClick = true;
    if (shouldDelete) {
      reveal(true);
      remove.click();
    } else if (dx < 0) reveal(true);
    else if (!actions.inert) close();
    else if (row.dataset.done === "0") complete.click();
  });
  content.addEventListener("click", event => {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  return close;
}

function updateTree(store, id, action, title, undo) {
  const request = store.getAll();
  request.onsuccess = () => {
    const tasks = request.result;
    const byId = new Map(tasks.map(task => [task.id, task]));
    const task = byId.get(id);
    if (!task) return;
    if (undo) undo.before = structuredClone(tasks);
    const childrenOf = parent => tasks.filter(child => child.parentId === parent.id);
    const setDone = (item, done) => {
      if (item.done === done) return;
      item.done = done;
      store.put(item);
    };
    function changeBranch(item, done) {
      for (const child of childrenOf(item)) changeBranch(child, done);
      if (action === "delete") store.delete(item.id);
      else setDone(item, done);
    }

    if (action === "add") {
      store.add({ title, parentId: id, done: false });
      setDone(task, false);
    } else {
      changeBranch(task, !task.done);
    }

    let child = task;
    for (let parent = byId.get(child.parentId); parent; parent = byId.get(child.parentId)) {
      const remaining = childrenOf(parent).filter(item => action !== "delete" || child !== task || item.id !== id);
      if (remaining.length) setDone(parent, remaining.every(item => item.done));
      child = parent;
    }
    if (undo) {
      const after = store.getAll();
      after.onsuccess = () => { undo.after = after.result; };
    }
  };
  return request;
}

function replaceTasks(store, tasks) {
  const request = store.clear();
  for (const task of tasks) store.put(task);
  return request;
}

function dismissUndo() {
  clearTimeout(undoTimer);
  undoEntry = undefined;
  undoBar.hidden = true;
}

undoButton.onclick = () => {
  const entry = undoEntry;
  if (!entry || saving) return;
  let changed = false;
  save(store => {
    const current = store.getAll();
    current.onsuccess = () => {
      if (JSON.stringify(current.result) !== JSON.stringify(entry.after)) return;
      replaceTasks(store, entry.before);
      changed = true;
    };
    return current;
  }).then(saved => {
    if (saved) {
      status.textContent = changed ? "Change undone." : "Tasks changed in another window. Undo is no longer available.";
      search.focus();
    }
  });
};

function readBackup(text) {
  const data = JSON.parse(text);
  if (data?.version !== 1 || !Array.isArray(data.tasks)) throw new Error("Invalid backup");
  const byId = new Map();
  for (const task of data.tasks) {
    if (!task || !Number.isSafeInteger(task.id) || task.id < 1 || byId.has(task.id) ||
        typeof task.title !== "string" || !task.title.trim() || task.title.length > 200 ||
        typeof task.done !== "boolean" ||
        (task.parentId != null && !Number.isSafeInteger(task.parentId))) {
      throw new Error("Invalid task");
    }
    const clean = { id: task.id, title: task.title, done: task.done };
    if (task.parentId != null) clean.parentId = task.parentId;
    byId.set(task.id, clean);
  }
  for (const task of byId.values()) {
    let item = task;
    for (let depth = 1; item.parentId != null; depth++) {
      item = byId.get(item.parentId);
      if (!item || depth > 2) throw new Error("Invalid subtask hierarchy");
    }
  }
  return [...byId.values()];
}

backupToggle.onclick = () => {
  backupActions.hidden = !backupActions.hidden;
  backupToggle.setAttribute("aria-expanded", String(!backupActions.hidden));
};

exportButton.onclick = async () => {
  try {
    const tasks = await runTransaction("readonly", store => store.getAll());
    const blob = new Blob([JSON.stringify({ version: 1, tasks }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "tree-do-backup.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch {
    status.textContent = "Could not export the backup.";
  }
};

importButton.onclick = () => backupFile.click();
backupFile.onchange = async () => {
  const file = backupFile.files[0];
  backupFile.value = "";
  if (!file) return;
  let tasks;
  try {
    tasks = readBackup(await file.text());
  } catch {
    status.textContent = "This file is not a valid Tree Do backup.";
    return;
  }
  if (!confirm(`Replace all tasks on this device with ${tasks.length} tasks from this backup?`)) return;
  if (await save(store => replaceTasks(store, tasks))) status.textContent = "Backup restored.";
};

function focusTaskEditor(input, editor) {
  const viewport = window.visualViewport;
  let frame;

  function positionEditor() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (document.activeElement !== input) return;
      const visibleTop = viewport?.offsetTop ?? 0;
      const visibleHeight = viewport?.height ?? window.innerHeight;
      const targetTop = visibleTop + Math.min(96, visibleHeight * 0.2);
      const distance = editor.getBoundingClientRect().top - targetTop;
      if (distance > 1) window.scrollBy({ top: distance, behavior: "instant" });
    });
  }

  // The keyboard can resize the visible viewport after focus returns.
  viewport?.addEventListener("resize", positionEditor);
  input.addEventListener("blur", () => {
    viewport?.removeEventListener("resize", positionEditor);
    cancelAnimationFrame(frame);
  }, { once: true });
  input.focus({ preventScroll: true });
  input.select();
  positionEditor();
}

function editTitle(task, label) {
  const surface = label.closest(".task-surface");
  if (saving || surface.nextElementSibling?.matches(".title-editor")) return;
  closeOpenRow?.();
  const editor = document.createElement("form");
  const input = document.createElement("input");
  const submit = document.createElement("button");
  const cancel = document.createElement("button");
  editor.className = "title-editor";
  input.type = "text";
  input.value = task.title;
  input.maxLength = 200;
  input.required = true;
  input.setAttribute("aria-label", "Edit task title");
  submit.textContent = "Save";
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.onclick = () => {
    if (saving) return;
    editor.remove();
    label.setAttribute("aria-expanded", "false");
    label.focus();
  };
  editor.onkeydown = event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      cancel.click();
    }
  };
  editor.onsubmit = async event => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) return;
    if (title === task.title) return cancel.onclick();
    await save(store => {
      const request = store.get(task.id);
      request.onsuccess = () => {
        if (request.result) store.put({ ...request.result, title });
      };
      return request;
    }, task.id, ".task-title");
  };
  editor.append(input, submit, cancel);
  label.setAttribute("aria-expanded", "true");
  surface.after(editor);
  focusTaskEditor(input, editor);
}

async function render() {
  const tasks = await runTransaction("readonly", store => store.getAll());
  closeOpenRow?.();
  const byParent = new Map();
  for (const task of tasks) {
    const parent = task.parentId ?? null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(task);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => Number(a.done) - Number(b.done) || a.id - b.id);
  }

  function renderTask(task, depth) {
    const row = document.createElement("li");
    const surface = document.createElement("div");
    const content = document.createElement("div");
    const actions = document.createElement("div");
    const title = document.createElement("button");
    const options = document.createElement("button");
    const complete = document.createElement("button");
    const remove = document.createElement("button");
    row.dataset.id = task.id;
    row.dataset.title = task.title;
    row.dataset.done = Number(task.done);
    surface.className = "task-surface";
    content.className = "task-content";
    actions.className = "task-actions";
    actions.inert = true;
    actions.setAttribute("aria-hidden", "true");
    title.className = "task-title";
    title.type = "button";
    title.textContent = task.title;
    title.setAttribute("aria-label", (task.done ? "Completed. " : "") + "Edit " + task.title);
    title.setAttribute("aria-expanded", "false");
    title.onclick = () => editTitle(task, title);
    options.className = "task-options";
    options.textContent = "⋯";
    options.setAttribute("aria-label", "Actions for " + task.title);
    options.setAttribute("aria-expanded", "false");
    complete.textContent = task.done ? "Reopen" : "Complete";
    remove.className = "task-delete";
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", "Delete " + task.title);
    const children = byParent.get(task.id) ?? [];
    function changeTask(action, message, focusId) {
      const undo = { message };
      return save(store => updateTree(store, task.id, action, undefined, undo), focusId, ".task-options", undo);
    }

    complete.onclick = () => changeTask("toggle", task.done ? "Task reopened." : "Task completed.", task.id);
    remove.onclick = () => changeTask("delete", children.length ? "Task and subtasks deleted." : "Task deleted.", task.parentId);
    content.append(title);
    if (children.length) {
      const progress = document.createElement("span");
      progress.className = "task-progress";
      progress.textContent = `${children.filter(child => child.done).length} of ${children.length} done`;
      content.append(progress);
    }
    content.append(options);
    actions.append(complete, remove);
    surface.append(content, actions);
    enableSwipe(row, content, options, actions, complete, remove);
    row.append(surface);

    if (depth < 2) {
      const fold = document.createElement("button");
      const branch = document.createElement("div");
      const nested = document.createElement("ul");
      const editor = document.createElement("form");
      const input = document.createElement("input");
      const submit = document.createElement("button");
      fold.className = "task-fold";
      fold.type = "button";
      fold.setAttribute("aria-label", "Subtasks for " + task.title);
      branch.className = "task-branch";
      branch.id = "branch-" + task.id;
      fold.setAttribute("aria-controls", branch.id);
      fold.onclick = () => {
        if (branch.hidden) expanded.add(task.id);
        else expanded.delete(task.id);
        filterTasks();
        if (!branch.hidden && !children.length) input.focus();
      };
      content.prepend(fold);
      nested.setAttribute("aria-label", "Subtasks for " + task.title);
      nested.append(...children.map(child => renderTask(child, depth + 1)));
      editor.className = "subtask-form row";
      input.type = "text";
      input.placeholder = "New subtask";
      input.setAttribute("aria-label", "New subtask for " + task.title);
      input.required = true;
      input.maxLength = 200;
      submit.textContent = "Add";
      editor.onsubmit = event => {
        event.preventDefault();
        const value = input.value.trim();
        if (value) save(store => updateTree(store, task.id, "add", value), task.id, ".subtask-form input");
      };
      editor.append(input, submit);
      branch.append(nested, editor);
      row.append(branch);
    }
    return row;
  }

  list.replaceChildren(...(byParent.get(null) ?? []).map(task => renderTask(task, 0)));
  filterTasks();
}

async function save(operation, focusId, selector = ".task-options", undo) {
  if (saving) return false;
  saving = true;
  try {
    await runTransaction("readwrite", operation);
    status.textContent = "";
    dismissUndo();
    if (undo?.after) {
      undoEntry = undo;
      undoMessage.textContent = undo.message;
      undoBar.hidden = false;
      undoTimer = setTimeout(dismissUndo, 10000);
    }
    await render();
    if (focusId != null) {
      const target = list.querySelector(`li[data-id="${focusId}"] ${selector}`);
      if (target && !target.closest("[hidden]")) target.focus();
      else if (undo?.after) undoButton.focus();
    } else if (undo?.after) {
      undoButton.focus();
    }
    return true;
  } catch {
    status.textContent = "Could not update the task list. Try again.";
    return false;
  } finally {
    saving = false;
  }
}

form.onsubmit = async event => {
  event.preventDefault();
  const title = field.value.trim();
  if (!title || add.disabled || saving) return;
  const previous = field.value;
  if (await save(store => store.add({ title, done: false })) && field.value === previous) field.value = "";
};

async function start() {
  try {
    db = await openDatabase();
    await render();
    add.disabled = false;
    exportButton.disabled = false;
    importButton.disabled = false;
  } catch {
    status.textContent = "Could not open local storage. Reload to try again.";
  }
}

start();
if ("serviceWorker" in navigator) {
  const updateNotice = document.querySelector("#update-notice");
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;

  function reload() {
    if (reloading) return;
    reloading = true;
    location.reload();
  }

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) return;
    const hasDraft = field.value || list.querySelector(".title-editor") ||
      [...list.querySelectorAll(".subtask-form input")].some(input => input.value);
    if (hasDraft || saving || undoEntry) updateNotice.hidden = false;
    else reload();
  });
  document.querySelector("#reload-app").onclick = () => {
    if (!saving) reload();
  };
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
    .catch(error => console.error(error));
}
