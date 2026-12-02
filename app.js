const form = document.querySelector("form");
const field = document.querySelector("#task");
const add = form.querySelector("button");
const list = document.querySelector("ul");
const status = document.querySelector("#status");
let db;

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
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    const title = document.createElement("span");
    const remove = document.createElement("button");
    checkbox.type = "checkbox";
    checkbox.checked = task.done;
    checkbox.onchange = async () => {
      const done = checkbox.checked;
      if (await save(store => store.put({ ...task, done }))) task.done = done;
      else checkbox.checked = task.done;
    };
    title.textContent = task.title;
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", "Delete " + task.title);
    remove.onclick = async () => {
      if (await save(store => store.delete(task.id))) row.remove();
    };
    label.append(checkbox, title);
    row.append(label, remove);
    return row;
  }));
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
