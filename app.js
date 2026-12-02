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

function filterTasks() {
  const query = search.value.trim().toLocaleLowerCase();
  let hasMatch = false;
  for (const row of list.children) {
    row.hidden = !row.querySelector("span").textContent.toLocaleLowerCase().includes(query);
    hasMatch ||= !row.hidden;
  }
  clearSearch.hidden = search.value === "";
  searchEmpty.hidden = !db || !query || hasMatch;
}

clearSearch.onclick = () => {
  search.value = "";
  filterTasks();
  search.focus();
};
search.oninput = filterTasks;

function sortTasks() {
  const rows = [...list.children];
  rows.sort((a, b) => Number(a.dataset.done) - Number(b.dataset.done) ||
    Number(a.dataset.id) - Number(b.dataset.id));
  const focused = document.activeElement;
  list.append(...rows);
  if (list.contains(focused)) focused.focus();
}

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

function enableSwipe(row, content, options, remove) {
  let start;
  let suppressClick = false;

  function reveal(open) {
    if (open && closeOpenRow !== close) closeOpenRow?.();
    row.classList.toggle("actions-open", open);
    options.setAttribute("aria-expanded", String(open));
    remove.hidden = !open;
    if (open) closeOpenRow = close;
    else if (closeOpenRow === close) closeOpenRow = undefined;
  }

  function close() {
    reveal(false);
  }

  options.onclick = () => {
    const open = remove.hidden;
    reveal(open);
    if (open) remove.focus();
  };
  row.addEventListener("keydown", event => {
    if (event.key === "Escape" && !remove.hidden) {
      close();
      options.focus();
    }
  });
  content.addEventListener("pointerdown", event => {
    suppressClick = false;
    if (event.isPrimary && event.pointerType !== "mouse") {
      start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
  });
  content.addEventListener("pointercancel", () => { start = undefined; });
  content.addEventListener("pointerup", event => {
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    start = undefined;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    suppressClick = true;
    reveal(dx < 0);
  });
  content.addEventListener("click", event => {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  return close;
}

async function render() {
  const tasks = await runTransaction("readonly", store => store.getAll());
  closeOpenRow?.();
  list.replaceChildren(...tasks.map(task => {
    const row = document.createElement("li");
    row.dataset.id = task.id;
    row.dataset.done = Number(task.done);
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    const title = document.createElement("span");
    const remove = document.createElement("button");
    const content = document.createElement("div");
    const options = document.createElement("button");
    content.className = "task-content";
    options.className = "task-options";
    options.textContent = "⋯";
    options.setAttribute("aria-label", "Actions for " + task.title);
    options.setAttribute("aria-expanded", "false");
    remove.hidden = true;
    const close = enableSwipe(row, content, options, remove);
    checkbox.type = "checkbox";
    checkbox.checked = task.done;
    checkbox.onchange = async () => {
      const done = checkbox.checked;
      checkbox.disabled = true;
      remove.disabled = true;
      const saved = await save(store => store.put({ ...task, done }));
      checkbox.disabled = false;
      remove.disabled = false;
      if (saved) {
        task.done = done;
        row.dataset.done = Number(done);
        sortTasks();
      } else {
        checkbox.checked = task.done;
      }
    };
    title.textContent = task.title;
    remove.className = "task-delete";
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", "Delete " + task.title);
    remove.onclick = async () => {
      checkbox.disabled = true;
      remove.disabled = true;
      if (await save(store => store.delete(task.id))) {
        const hadFocus = row.contains(document.activeElement);
        close();
        row.remove();
        if (hadFocus) field.focus();
        filterTasks();
      } else {
        checkbox.disabled = false;
        remove.disabled = false;
      }
    };
    label.append(checkbox, title);
    content.append(label, options);
    row.append(content, remove);
    return row;
  }));
  sortTasks();
  filterTasks();
}

async function save(operation) {
  try {
    await runTransaction("readwrite", operation);
    status.textContent = "";
    return true;
  } catch {
    status.textContent = "Could not save your change. Try again.";
    return false;
  }
}

form.onsubmit = async event => {
  event.preventDefault();
  const title = field.value.trim();
  if (!title || add.disabled) return;
  add.disabled = true;
  if (await save(store => store.add({ title, done: false }))) {
    field.value = "";
    await render().catch(() => { status.textContent = "Task saved. Reload to see it."; });
  }
  add.disabled = false;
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
