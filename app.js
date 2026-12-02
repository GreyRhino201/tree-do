const form = document.querySelector("form");
const field = document.querySelector("#task");
const add = form.querySelector("button");
const list = document.querySelector("ul");
const status = document.querySelector("#status");
const search = document.querySelector("#search");
const clearSearch = document.querySelector("#clear-search");
const searchEmpty = document.querySelector("#search-empty");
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
    const titleMatches = row.querySelector(".task-title").textContent.toLocaleLowerCase().includes(query);
    if (children) {
      branch.hidden = !expanded.has(Number(row.dataset.id)) && !(query && descendantMatches);
      row.querySelector(".task-fold").setAttribute("aria-expanded", String(!branch.hidden));
    }
    row.hidden = !titleMatches && !descendantMatches;
    return !row.hidden;
  }
  const hasMatch = [...list.children].map(matches).some(Boolean);
  clearSearch.hidden = search.value === "";
  searchEmpty.hidden = !db || !query || hasMatch;
}

clearSearch.onclick = () => {
  search.value = "";
  filterTasks();
  search.focus();
};
search.oninput = filterTasks;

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

function updateTree(store, id, action, title) {
  const request = store.getAll();
  request.onsuccess = () => {
    const tasks = request.result;
    const byId = new Map(tasks.map(task => [task.id, task]));
    const task = byId.get(id);
    if (!task) return;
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
  };
  return request;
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
    const title = document.createElement("span");
    const options = document.createElement("button");
    const complete = document.createElement("button");
    const remove = document.createElement("button");
    row.dataset.id = task.id;
    row.dataset.done = Number(task.done);
    surface.className = "task-surface";
    content.className = "task-content";
    actions.className = "task-actions";
    actions.inert = true;
    actions.setAttribute("aria-hidden", "true");
    title.className = "task-title";
    title.textContent = task.title;
    options.className = "task-options";
    options.textContent = "⋯";
    options.setAttribute("aria-label", "Actions for " + task.title);
    options.setAttribute("aria-expanded", "false");
    complete.textContent = task.done ? "Reopen" : "Complete";
    remove.className = "task-delete";
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", "Delete " + task.title);
    const children = byParent.get(task.id) ?? [];
    complete.onclick = () => save(store => updateTree(store, task.id, "toggle"), task.id);
    remove.onclick = () => {
      if (children.length && !confirm("Delete this task and all its subtasks?")) return;
      save(store => updateTree(store, task.id, "delete"), task.parentId);
    };
    content.append(title, options);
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
      fold.textContent = children.length ? `Subtasks (${children.length})` : "Add subtask";
      fold.setAttribute("aria-label", fold.textContent + " for " + task.title);
      branch.className = "task-branch";
      branch.id = "branch-" + task.id;
      fold.setAttribute("aria-controls", branch.id);
      fold.onclick = () => {
        if (branch.hidden) expanded.add(task.id);
        else expanded.delete(task.id);
        filterTasks();
        if (!branch.hidden && !children.length) input.focus();
      };
      row.append(fold);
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

async function save(operation, focusId, selector = ".task-options") {
  if (saving) return;
  saving = true;
  try {
    await runTransaction("readwrite", operation);
    status.textContent = "";
    await render();
    if (focusId != null) {
      list.querySelector(`li[data-id="${focusId}"] ${selector}`)?.focus();
    }
  } catch {
    status.textContent = "Could not update the task list. Try again.";
  } finally {
    saving = false;
  }
}

form.onsubmit = async event => {
  event.preventDefault();
  const title = field.value.trim();
  if (!title || add.disabled || saving) return;
  const previous = field.value;
  await save(store => store.add({ title, done: false }));
  if (!status.textContent && field.value === previous) field.value = "";
};

async function start() {
  try {
    db = await openDatabase();
    await render();
    add.disabled = false;
  } catch {
    status.textContent = "Could not open local storage. Reload to try again.";
  }
}

start();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(error => console.error(error));
}
