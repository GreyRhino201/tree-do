const form = document.querySelector("form");
const field = document.querySelector("#task");
const add = form.querySelector("button");
const list = document.querySelector("ul");
const status = document.querySelector("#status");
const search = document.querySelector("#search");
const searchToggle = document.querySelector("#search-toggle");
const binIcon = document.querySelector("#bin-icon");
let db;

function filterTasks() {
  const query = search.value.trim().toLocaleLowerCase();
  for (const row of list.children) {
    row.hidden = !row.querySelector("span").textContent.toLocaleLowerCase().includes(query);
  }
}

function toggleSearch(open) {
  search.hidden = !open;
  searchToggle.setAttribute("aria-expanded", String(open));
  searchToggle.setAttribute("aria-label", open ? "Close task search" : "Search tasks");
  if (open) {
    search.focus();
  } else {
    search.value = "";
    filterTasks();
    searchToggle.focus();
  }
}

searchToggle.onclick = () => toggleSearch(search.hidden);
search.oninput = filterTasks;
search.onkeydown = event => {
  if (event.key === "Escape") toggleSearch(false);
};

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

async function render() {
  const tasks = await runTransaction("readonly", store => store.getAll());
  list.replaceChildren(...tasks.map(task => {
    const row = document.createElement("li");
    row.dataset.id = task.id;
    row.dataset.done = Number(task.done);
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    const title = document.createElement("span");
    const remove = document.createElement("button");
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
    remove.className = "icon-button";
    remove.append(binIcon.content.cloneNode(true));
    remove.setAttribute("aria-label", "Delete " + task.title);
    remove.onclick = async () => {
      checkbox.disabled = true;
      remove.disabled = true;
      if (await save(store => store.delete(task.id))) {
        row.remove();
      } else {
        checkbox.disabled = false;
        remove.disabled = false;
      }
    };
    label.append(checkbox, title);
    row.append(label, remove);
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
