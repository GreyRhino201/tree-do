const form = document.querySelector("form");
const field = document.querySelector("#task");
const add = form.querySelector("button");
const list = document.querySelector("#tasks");
const newCategory = document.querySelector("#new-category");
const categoryCreate = document.querySelector("#category-create");
const status = document.querySelector("#status");
const search = document.querySelector("#search");
const clearSearch = document.querySelector("#clear-search");
const searchStatus = document.querySelector("#search-status");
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
const openCategoryForms = new Set();
const categoryNames = new Map();
const categoryTaskDrafts = new Map();

const searchFolds = new Map();
const collapsedCategories = new Set();
const searchCategories = new Set();
const transitions = new WeakMap();

// Hide only after closing so the surrounding rows move with the panel.
function setPanel(panel, toggle, open, animate = false) {
  const prior = transitions.get(panel);
  const motion = animate && panel.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const from = motion ? panel.getBoundingClientRect().height : 0;
  prior?.cancel();
  transitions.delete(panel);
  toggle.setAttribute("aria-expanded", String(open));
  panel.inert = !open;
  panel.hidden = !open && !motion;
  if (!motion) return;
  const to = open ? panel.getBoundingClientRect().height : 0;
  const animation = panel.animate([
    { height: from + "px", overflow: "hidden" },
    { height: to + "px", overflow: "hidden" }
  ], { duration: open ? 155 : 125, easing: "ease-out" });
  transitions.set(panel, animation);
  animation.onfinish = () => {
    if (transitions.get(panel) !== animation) return;
    panel.hidden = !open;
    transitions.delete(panel);
  };
}

function normalize(text) {
  return text.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function filterTasks() {
  const query = normalize(search.value.trim());
  const words = query.split(/\s+/);
  let count = 0;
  let categories = 0;
  function matches(row, terms) {
    const branch = row.querySelector(":scope > .task-branch");
    const children = branch?.firstElementChild;
    const descendantMatches = children ? [...children.children].map(child => matches(child, terms)).some(Boolean) : false;
    const title = normalize(row.dataset.title);
    const titleMatches = terms.every(word => title.includes(word));
    if (query && titleMatches) count++;
    if (children) {
      const id = Number(row.dataset.id);
      const open = query ? searchFolds.get(id) ?? descendantMatches : expanded.has(id);
      setPanel(branch, row.querySelector(".task-fold"), open);
    }
    row.hidden = (!titleMatches && !descendantMatches) ||
      (!query && !showCompleted && row.dataset.done === "1");
    return !row.hidden;
  }
  for (const section of list.children) {
    const rows = section.querySelector(".category-tasks");
    const collapsed = query ? searchCategories : collapsedCategories;
    setPanel(rows, section.querySelector(".category-fold"), !collapsed.has(Number(section.dataset.category)));
    const name = normalize(rows.getAttribute("aria-label"));
    const terms = words.filter(word => !name.includes(word));
    const visible = [...rows.children].map(row => matches(row, terms)).some(Boolean);
    section.hidden = Boolean(query && terms.length && !visible);
    if (!section.hidden) categories++;
  }
  const done = list.querySelectorAll('li[data-done="1"]').length;
  completedToggle.hidden = !done || Boolean(query);
  completedToggle.textContent = `Done (${done})`;
  completedToggle.setAttribute("aria-label", `${showCompleted ? "Hide" : "Show"} completed tasks (${done})`);
  completedToggle.setAttribute("aria-expanded", String(showCompleted));
  clearSearch.hidden = search.value === "";
  searchStatus.hidden = !db || !query;
  searchStatus.textContent = !categories ? "No matches. Try fewer words." :
    `${count} matching task${count === 1 ? "" : "s"} in ${categories} categor${categories === 1 ? "y" : "ies"} · Includes completed`;
}

function updateSearch() {
  closeOpenRow?.();
  searchFolds.clear();
  searchCategories.clear();
  filterTasks();
}

function resetSearch() {
  if (!search.value) return;
  search.value = "";
  updateSearch();
}

clearSearch.onclick = () => {
  resetSearch();
  search.focus();
};
search.oninput = () => {
  const scrolled = search.closest(".task-search").getBoundingClientRect().top <= 0;
  updateSearch();
  if (scrolled) search.closest(".task-search").scrollIntoView({ block: "start" });
};
document.addEventListener("keydown", event => {
  if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key === "/" && !event.target.matches("input, textarea, [contenteditable]")) {
    event.preventDefault();
    search.focus();
    search.select();
  } else if (event.target === search && event.key === "Escape") {
    event.preventDefault();
    if (search.value) clearSearch.click();
    else search.blur();
  } else if (event.target === search && event.key === "Enter") {
    search.blur();
  }
});
document.addEventListener("pointerdown", event => {
  if (!event.target.closest(".actions-open > .task-surface")) closeOpenRow?.();
});
completedToggle.onclick = () => {
  showCompleted = !showCompleted;
  filterTasks();
};

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tree-do", 2);
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) request.result.createObjectStore("tasks", { keyPath: "id", autoIncrement: true });
      request.result.createObjectStore("categories", { keyPath: "id", autoIncrement: true });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onblocked = () => { status.textContent = "Close other Tree Do windows to update your task storage."; };
    request.onerror = () => reject(request.error);
  });
}

function runTransaction(mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(["tasks", "categories"], mode);
    const request = operation(transaction.objectStore("tasks"), transaction.objectStore("categories"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function enableSwipe(row, content, options, actions, complete) {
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
  const toggleThreshold = () => Math.min(96, content.offsetWidth * 0.3);

  function clearDrag() {
    start = undefined;
    content.classList.remove("dragging", "toggle-armed", "swiping-right");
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
      if (Math.abs(dy) >= 8 && Math.abs(dx) < Math.abs(dy) * 1.5) return clearDrag();
      if (Math.abs(dx) < 8) return;
      start.dragging = true;
      content.classList.add("dragging");
    }
    const armed = !start.offset && dx >= toggleThreshold();
    content.classList.toggle("toggle-armed", armed);
    content.classList.toggle("swiping-right", !start.offset && dx > 0);
    const offset = Math.max(-actions.offsetWidth, Math.min(start.offset ? 0 : 112, dx - start.offset));
    content.style.setProperty("--drag-offset", offset + "px");
  });

  content.addEventListener("pointercancel", clearDrag);
  content.addEventListener("pointerup", event => {
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const wasDragging = start.dragging;
    const shouldToggle = !start.offset && dx >= toggleThreshold();
    clearDrag();
    if (!wasDragging || Math.abs(dx) < 32 || Math.abs(dx) < Math.abs(dy) * 1.5) {
      suppressClick = wasDragging;
      return;
    }
    suppressClick = true;
    if (dx < 0) reveal(true);
    else if (!actions.inert) close();
    else if (shouldToggle) complete.click();
  });
  content.addEventListener("click", event => {
    if (!suppressClick && !actions.inert && !options.contains(event.target)) {
      close();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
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

function readState() {
  return runTransaction("readonly", (tasks, categories) => {
    const taskRequest = tasks.getAll();
    const categoryRequest = categories.getAll();
    return { get result() { return { tasks: taskRequest.result, categories: categoryRequest.result }; } };
  });
}

function readBackup(text) {
  const data = JSON.parse(text);
  if (![1, 2].includes(data?.version) || !Array.isArray(data.tasks) ||
      (data.version === 2 && !Array.isArray(data.categories))) throw new Error("Invalid backup");
  const categories = new Map();
  for (const category of data.version === 2 ? data.categories : []) {
    if (!category || !Number.isSafeInteger(category.id) || category.id < 1 ||
        categories.has(category.id) || typeof category.name !== "string" ||
        !category.name.trim() || category.name.length > 80) throw new Error("Invalid category");
    categories.set(category.id, { id: category.id, name: category.name });
  }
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
    if (data.version === 2 && task.categoryId != null) {
      if (task.parentId != null || !categories.has(task.categoryId)) throw new Error("Invalid task category");
      clean.categoryId = task.categoryId;
    }
    if (data.version === 2 && task.position != null) {
      if (!Number.isSafeInteger(task.position) || task.position < 0 || task.parentId != null) {
        throw new Error("Invalid task position");
      }
      clean.position = task.position;
    }
    byId.set(task.id, clean);
  }
  for (const task of byId.values()) {
    let item = task;
    for (let depth = 1; item.parentId != null; depth++) {
      item = byId.get(item.parentId);
      if (!item || depth > 2) throw new Error("Invalid subtask hierarchy");
    }
  }
  return { tasks: [...byId.values()], categories: [...categories.values()] };
}

backupToggle.onclick = () => {
  setPanel(backupActions, backupToggle, backupToggle.getAttribute("aria-expanded") !== "true", true);
};

exportButton.onclick = async () => {
  try {
    const state = await readState();
    const blob = new Blob([JSON.stringify({ version: 2, ...state }, null, 2)], { type: "application/json" });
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
  let backup;
  try {
    backup = readBackup(await file.text());
  } catch {
    status.textContent = "This file is not a valid Tree Do backup.";
    return;
  }
  if (!confirm(`Replace all tasks and categories on this device with this backup (${backup.tasks.length} tasks)?`)) return;
  if (await save((tasks, categories) => {
    const request = replaceTasks(tasks, backup.tasks);
    categories.clear();
    for (const category of backup.categories) categories.put(category);
    tasks.transaction.addEventListener("complete", () => {
      openCategoryForms.clear();
      categoryNames.clear();
      categoryTaskDrafts.clear();
      expanded.clear();
      collapsedCategories.clear();
      searchCategories.clear();
      searchFolds.clear();
    }, { once: true });
    return request;
  })) status.textContent = "Backup restored.";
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

function inCategory(task, id) {
  return task.parentId == null && (task.categoryId ?? 0) === id;
}

function compareTasks(a, b) {
  return Number(a.done) - Number(b.done) ||
    (a.position ?? a.id) - (b.position ?? b.id) || a.id - b.id;
}

function moveTask(store, categoryId, taskId, direction) {
  const request = store.getAll();
  request.onsuccess = () => {
    const tasks = request.result.filter(task => inCategory(task, categoryId)).sort(compareTasks);
    const index = tasks.findIndex(task => task.id === taskId);
    const target = tasks[index + direction];
    if (index < 0 || !target || target.done !== tasks[index].done) return;
    [tasks[index], tasks[index + direction]] = [target, tasks[index]];
    tasks.forEach((task, position) => {
      if (task.position !== position) store.put({ ...task, position });
    });
  };
  return request;
}

function addCategoryTask(store, categoryId, title) {
  return store.add(categoryId ? { title, done: false, categoryId } : { title, done: false });
}

function categoryForm(label, value, actionText, submit) {
  const form = document.createElement("form");
  const input = document.createElement("input");
  const button = document.createElement("button");
  form.className = "row category-form";
  input.type = "text";
  input.required = true;
  input.maxLength = actionText === "Add" ? 200 : 80;
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.value = value;
  button.textContent = actionText;
  form.append(input, button);
  form.onsubmit = event => {
    event.preventDefault();
    const value = input.value.trim();
    if (value && !saving) submit(value);
  };
  return form;
}

function categoryButton(glyph, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "category-icon";
  button.textContent = glyph;
  button.setAttribute("aria-label", label);
  return button;
}

function renderCategory(category, tasks, renderTask) {
  const { id, name } = category;
  const section = document.createElement("section");
  const header = document.createElement("div");
  const heading = document.createElement("h2");
  const rule = document.createElement("span");
  const addTask = categoryButton("+", "Add task to " + name);
  const edit = categoryButton("✎", categoryNames.has(id) ? "Cancel editing " + name : "Edit " + name);
  const rows = document.createElement("ul");
  section.dataset.category = id;
  header.className = "category-heading";
  const fold = document.createElement("button");
  fold.type = "button";
  fold.className = "category-fold";
  fold.textContent = name;
  rows.id = "category-tasks-" + id;
  fold.setAttribute("aria-controls", rows.id);
  function showRows(open) {
    const collapsed = search.value.trim() ? searchCategories : collapsedCategories;
    if (open) collapsed.delete(id);
    else collapsed.add(id);
    setPanel(rows, fold, open, true);
  }
  fold.onclick = () => showRows(fold.getAttribute("aria-expanded") !== "true");
  heading.append(fold);
  rule.className = "category-rule";
  header.append(heading, rule, addTask, edit);
  section.append(header);

  const taskForm = categoryForm("New task in " + name, categoryTaskDrafts.get(id) ?? "", "Add", async title => {
    categoryTaskDrafts.delete(id);
    if (await save(store => addCategoryTask(store, id, title))) {
      const wasCollapsed = collapsedCategories.delete(id);
      if (search.value) resetSearch();
      else if (wasCollapsed) filterTasks();
      list.querySelector(`[data-category="${id}"] .category-add input`)?.focus();
    } else {
      categoryTaskDrafts.set(id, title);
    }
  });
  taskForm.classList.add("category-add");
  taskForm.id = "add-to-category-" + id;
  taskForm.hidden = !openCategoryForms.has(id);
  taskForm.firstElementChild.oninput = event => categoryTaskDrafts.set(id, event.target.value);
  addTask.textContent = taskForm.hidden ? "+" : "×";
  addTask.setAttribute("aria-controls", taskForm.id);
  addTask.setAttribute("aria-expanded", String(!taskForm.hidden));
  addTask.onclick = () => {
    const open = !openCategoryForms.has(id);
    setPanel(taskForm, addTask, open, true);
    addTask.textContent = open ? "×" : "+";
    if (!open) openCategoryForms.delete(id);
    else {
      if (rows.inert) showRows(true);
      openCategoryForms.add(id);
      taskForm.firstElementChild.focus();
    }
  };
  section.append(taskForm);

  edit.textContent = categoryNames.has(id) ? (id ? "Cancel" : "Done") : (id ? "Edit" : "Sort");
  edit.classList.add("category-edit");
  edit.setAttribute("aria-expanded", String(categoryNames.has(id)));
  edit.onclick = () => {
    if (saving) return;
    if (categoryNames.has(id)) categoryNames.delete(id);
    else {
      categoryNames.set(id, name);
      (search.value.trim() ? searchCategories : collapsedCategories).delete(id);
    }
    const replacement = renderCategory(category, tasks, renderTask);
    closeOpenRow?.();
    section.replaceWith(replacement);
    filterTasks();
    (replacement.querySelector(".category-rename input") ?? replacement.querySelector(".category-edit")).focus();
  };
  if (categoryNames.has(id) && id) {
    const rename = categoryForm("Category name", categoryNames.get(id), "Save", async name => {
      categoryNames.delete(id);
      if (await save((_, categories) => categories.put({ id, name }))) {
        list.querySelector(`[data-category="${id}"] .category-edit`)?.focus();
      } else {
        categoryNames.set(id, name);
      }
    });
    rename.classList.add("category-rename");
    rename.firstElementChild.oninput = event => categoryNames.set(id, event.target.value);
    section.append(rename);
  }
  if (!id) {
    edit.setAttribute("aria-label", "Reorder uncategorized tasks");
    edit.hidden = tasks.length < 2 && !categoryNames.has(id);
  }

  rows.className = "category-tasks";
  rows.setAttribute("aria-label", name);
  const reordering = categoryNames.has(id);
  rows.append(...tasks.map((task, index) => {
    const row = renderTask(task, 0);
    if (reordering) {
      const arrows = document.createElement("div");
      arrows.className = "task-order";
      for (const [direction, glyph, word] of [[-1, "↑", "up"], [1, "↓", "down"]]) {
        const button = categoryButton(glyph, `Move ${task.title} ${word}`);
        button.classList.add("move-" + word);
        button.disabled = tasks[index + direction]?.done !== task.done;
        button.onclick = () => save(store => moveTask(store, id, task.id, direction), task.id,
          ".move-" + word);
        arrows.append(button);
      }
      row.querySelector(".task-content").append(arrows);
    }
    return row;
  }));
  section.append(rows);
  return section;
}

newCategory.onclick = () => {
  const open = newCategory.getAttribute("aria-expanded") !== "true";
  setPanel(categoryCreate, newCategory, open, true);
  newCategory.textContent = open ? "Cancel" : "+ New category";
  if (open) categoryCreate.querySelector("input").focus();
};
categoryCreate.onsubmit = async event => {
  event.preventDefault();
  const field = categoryCreate.querySelector("input");
  const name = field.value.trim();
  if (name && await save((_, categories) => categories.add({ name }))) {
    field.value = "";
    resetSearch();
    newCategory.textContent = "+ New category";
    setPanel(categoryCreate, newCategory, false, true);
    newCategory.focus();
  }
};

async function render() {
  const { tasks, categories } = await readState();
  closeOpenRow?.();
  const byParent = new Map();
  for (const task of tasks) {
    const parent = task.parentId ?? null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(task);
  }
  for (const siblings of byParent.values()) {
    siblings.sort(compareTasks);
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
    const check = document.createElement("button");
    check.className = "task-check";
    check.type = "button";
    check.setAttribute("aria-label", complete.textContent + " " + task.title);
    check.onclick = complete.onclick;
    surface.dataset.swipe = complete.textContent;
    content.append(check, title);
    if (children.length) {
      const progress = document.createElement("span");
      progress.className = "task-progress";
      const done = children.filter(child => child.done).length;
      progress.textContent = `${done}/${children.length}`;
      progress.title = `${done} of ${children.length} subtasks done`;
      content.append(progress);
    }
    content.append(options);
    actions.append(complete, remove);
    surface.append(content, actions);
    enableSwipe(row, content, options, actions, complete);
    row.append(surface);

    if (depth < 2) {
      const fold = document.createElement("button");
      const branch = document.createElement("div");
      const nested = document.createElement("ul");
      const editor = document.createElement("form");
      const input = document.createElement("input");
      const submit = document.createElement("button");
      fold.className = children.length ? "task-fold" : "task-fold empty";
      fold.type = "button";
      fold.setAttribute("aria-label", (children.length ? "Subtasks for " : "Add subtask to ") + task.title);
      branch.className = "task-branch";
      branch.id = "branch-" + task.id;
      fold.setAttribute("aria-controls", branch.id);
      fold.onclick = () => {
        const open = fold.getAttribute("aria-expanded") !== "true";
        if (search.value.trim()) searchFolds.set(task.id, open);
        else if (open) expanded.add(task.id);
        else expanded.delete(task.id);
        setPanel(branch, fold, open, true);
        if (open && !children.length) input.focus();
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
      editor.onsubmit = async event => {
        event.preventDefault();
        const value = input.value.trim();
        if (!value) return;
        const selector = ":scope > .task-branch > .subtask-form input";
        const categoryId = Number(row.closest("section").dataset.category);
        const ancestors = [];
        for (let item = row; item; item = item.parentElement.closest("li")) {
          ancestors.push(Number(item.dataset.id));
        }
        if (await save(store => updateTree(store, task.id, "add", value))) {
          ancestors.forEach(id => expanded.add(id));
          collapsedCategories.delete(categoryId);
          resetSearch();
          list.querySelector(`li[data-id="${task.id}"]`)?.querySelector(selector)?.focus();
        }
      };
      editor.append(input, submit);
      branch.append(nested, editor);
      row.append(branch);
    }
    return row;
  }

  const roots = byParent.get(null) ?? [];
  const sections = [];
  if (!categories.length || roots.some(task => inCategory(task, 0)) || openCategoryForms.has(0)) {
    sections.push(renderCategory({ id: 0, name: "Uncategorized" },
      roots.filter(task => inCategory(task, 0)), renderTask));
  }
  for (const category of categories) {
    sections.push(renderCategory(category, roots.filter(task => inCategory(task, category.id)), renderTask));
  }
  list.replaceChildren(...sections);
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
      if (target && !target.disabled && !target.closest("[hidden]")) target.focus();
      else if (undo?.after) undoButton.focus();
      else if (target?.disabled) target.closest(".task-order")?.querySelector("button:not(:disabled)")?.focus();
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
  if (await save(store => addCategoryTask(store, 0, title)) && field.value === previous) {
    field.value = "";
    const wasCollapsed = collapsedCategories.delete(0);
    if (search.value) resetSearch();
    else if (wasCollapsed) filterTasks();
    field.focus();
  }
};

async function start() {
  try {
    db = await openDatabase();
    await render();
    add.disabled = false;
    exportButton.disabled = false;
    importButton.disabled = false;
    newCategory.disabled = false;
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
    const hasDraft = field.value || categoryCreate.querySelector("input").value ||
      list.querySelector(".title-editor, .category-rename") ||
      [...list.querySelectorAll(".subtask-form input, .category-add input")].some(input => input.value);
    if (hasDraft || saving || undoEntry) updateNotice.hidden = false;
    else reload();
  });
  document.querySelector("#reload-app").onclick = () => {
    if (!saving) reload();
  };
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
    .catch(error => console.error(error));
}
