const form = document.querySelector("#quick-add");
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
let board;
let members = [];
let mineOnly = false;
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
    const titleMatches = (!mineOnly || row.dataset.assignee === userId) && terms.every(word => title.includes(word));
    if (query && titleMatches) count++;
    if (children) {
      const id = Number(row.dataset.id);
      const open = query || mineOnly ? searchFolds.get(id) ?? descendantMatches : expanded.has(id);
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
    section.hidden = Boolean((mineOnly || (query && terms.length)) && !visible);
    if (!section.hidden) categories++;
  }
  const done = list.querySelectorAll('li[data-done="1"]').length;
  completedToggle.hidden = !done || Boolean(query);
  completedToggle.textContent = `Done (${done})`;
  completedToggle.setAttribute("aria-label", `${showCompleted ? "Hide" : "Show"} completed tasks (${done})`);
  completedToggle.setAttribute("aria-expanded", String(showCompleted));
  clearSearch.hidden = search.value === "";
  searchStatus.hidden = !board || (!query && (!mineOnly || categories > 0));
  searchStatus.textContent = !categories ? (mineOnly && !query ? "No visible tasks assigned to you." : "No matches. Try fewer words.") :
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
  if (!document.querySelector("#settings-page").hidden) return;
  if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key === "/" && !event.target.matches("input, textarea, [contenteditable]")) {
    event.preventDefault();
    if (!calendar.hidden) showCalendar(false);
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

function appendItem(items, item) {
  const id = items.reduce((max, entry) => Math.max(max, entry.id), 0) + 1;
  items.push({ id, ...item });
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

function requireUnchanged(condition) {
  if (!condition) throw Error("Someone changed this item. Your change wasn’t saved. Review the latest list before retrying.");
}

function editField(item, original, key, value) {
  if (value === original[key]) return;
  requireUnchanged(item[key] === original[key] || item[key] === value);
  if (value === undefined) delete item[key];
  else item[key] = value;
}

function updateTree(tasks, original, action, title, dueBy, details = {}) {
  const id = original.id;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const task = byId.get(id);
  requireUnchanged(task);
  const childrenOf = parent => tasks.filter(child => child.parentId === parent.id);
  function changeBranch(item, done) {
    // Never delete an unseen child or toggle someone else's new work.
    const before = board.tasks.find(entry => entry.id === item.id);
    requireUnchanged(before && before.parentId === item.parentId);
    if (action === "delete") requireUnchanged(JSON.stringify(before) === JSON.stringify(item));
    else requireUnchanged(before.done === item.done && before.dueBy === item.dueBy &&
      before.repeat === item.repeat && before.every === item.every);
    const children = childrenOf(item);
    requireUnchanged(children.length === board.tasks.filter(entry => entry.parentId === item.id).length);
    for (const child of children) changeBranch(child, done);
    if (action === "delete") tasks.splice(tasks.indexOf(item), 1);
    else {
      item.done = done;
      if (done && !before.done && currentList === "family") item.completedBy = userId;
      if (!done) delete item.completedBy;
      if (done && !before.done && item.repeat) advanceTask(tasks, item);
      else if (done && children.some(child => !child.done)) {
        item.done = false;
        delete item.completedBy;
      }
    }
  }
  if (action === "add") {
    appendItem(tasks, { title, parentId: id, done: false, dueBy, ...details });
    task.done = false;
    delete task.completedBy;
  } else {
    changeBranch(task, !original.done);
  }
  updateParents(tasks, task.parentId);
}

function updateParents(tasks, parentId) {
  while (parentId != null) {
    const parent = tasks.find(item => item.id === parentId);
    const children = tasks.filter(item => item.parentId === parentId);
    parentId = parent.parentId;
    if (children.length) {
      const wasDone = parent.done;
      parent.done = children.every(item => item.done);
      if (!parent.done) delete parent.completedBy;
      if (!wasDone && parent.done) {
        if (currentList === "family") parent.completedBy = userId;
        if (parent.repeat) advanceTask(tasks, parent);
      }
    }
  }
}

function dismissUndo() {
  clearTimeout(undoTimer);
  undoEntry = undefined;
  undoBar.hidden = true;
}

undoButton.onclick = () => {
  const entry = undoEntry;
  if (!entry || saving) return;
  save((tasks, _, changed) => {
    requireUnchanged(!changed);
    tasks.splice(0, tasks.length, ...entry.before);
  }).then(saved => {
    if (saved) status.textContent = "Change undone.";
  });
};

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
    if (task.dueBy != null) {
      if (!validDate(task.dueBy)) throw Error("Invalid due date");
      clean.dueBy = task.dueBy;
    }
    if (task.repeat != null) {
      if (!task.dueBy || !["day","week","month","year"].includes(task.repeat) ||
        !Number.isInteger(task.every) || task.every < 1 || task.every > 365 ||
        !Number.isInteger(task.anchor) || task.anchor < 1 || task.anchor > 31) throw Error("Invalid repeat");
      Object.assign(clean, { repeat: task.repeat, every: task.every, anchor: task.anchor });
    }
    if (task.remind != null) {
      if (!task.dueBy || typeof task.remind !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(task.remind)) throw Error("Invalid reminder");
      clean.remind = task.remind;
      if (task.early === true) clean.early = true;
    }
    for (const key of ["assignee","completedBy"]) {
      if (task[key] == null) continue;
      if (typeof task[key] !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(task[key])) throw Error("Invalid member");
      clean[key] = task[key];
    }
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
    const state = board;
    const blob = new Blob([JSON.stringify({ version: 2, ...state }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "tree-do-" + currentList + "-backup.json";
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
  const sourceBoard = board;
  const file = backupFile.files[0];
  backupFile.value = "";
  if (!file) return;
  let backup;
  try {
    backup = readBackup(await file.text());
  } catch {
    notice.textContent = "This file is not a valid Tree Do backup.";
    return;
  }
  if (board !== sourceBoard) return;
  for (const item of backup.tasks) {
    for (const key of ["assignee", "completedBy"]) {
      if (currentList !== "family" || !members.some(member => member.id === item[key])) delete item[key];
    }
  }
  const destination = currentList === "family" ? "the shared list for everyone in this family" : "your personal list";
  if (!confirm(`Replace ${destination} with ${backup.tasks.length} tasks and ${backup.categories.length} categories?`)) return;
  if (await save((tasks, categories, changed) => {
    requireUnchanged(!changed);
    tasks.splice(0, tasks.length, ...backup.tasks);
    categories.splice(0, categories.length, ...backup.categories);
  })) {
    resetView();
    render();
    status.textContent = "Backup restored.";
    closeSettings();
  }
};

function resetView() {
  openCategoryForms.clear();
  categoryNames.clear();
  categoryTaskDrafts.clear();
  expanded.clear();
  collapsedCategories.clear();
  searchCategories.clear();
  searchFolds.clear();
  dismissUndo();
}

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
  const due = dueControl(editor, task.dueBy, true, task);
  const category = document.createElement("select");
  if (board.categories.length) {
    const label = document.createElement("label");
    label.className = "task-category";
    label.append("Category", category);
    if (task.parentId != null) category.add(new Option("Keep under parent", ""));
    category.add(new Option("Uncategorized", "0"));
    for (const { id, name } of board.categories) category.add(new Option(name, String(id)));
    category.value = task.parentId != null ? "" : String(task.categoryId ?? 0);
    editor.append(label);
    if (task.parentId != null) {
      const note = document.createElement("small");
      note.textContent = "Choosing a category moves this subtask out of its parent.";
      note.hidden = true;
      category.onchange = () => { note.hidden = category.value === ""; };
      editor.append(note);
    }
  }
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
    const destination = Number(category.value);
    const moving = category.value !== "" && !inCategory(task, destination);
    const details = due.details();
    if (!moving && title === task.title && due.value === (task.dueBy || "") &&
        Object.keys(details).every(key => details[key] === task[key])) return cancel.onclick();
    const undo = moving ? { message: "Moved to " + category.selectedOptions[0].text + "." } : undefined;
    const dueBy = due.value || undefined;
    const saved = await save((tasks, categories) => {
      const item = tasks.find(item => item.id === task.id);
      requireUnchanged(item);
      editField(item, task, "title", title);
      if (Object.keys(details).some(key => key !== "assignee" && details[key] !== task[key]) || dueBy !== task.dueBy) {
        for (const key of ["dueBy","repeat","every","anchor","remind","early"]) requireUnchanged(item[key] === task[key]);
      }
      editField(item, task, "dueBy", dueBy);
      for (const [key, value] of Object.entries(details)) editField(item, task, key, value);
      if (moving) {
        requireUnchanged(item.categoryId === task.categoryId && item.parentId === task.parentId);
        requireUnchanged(!destination || categories.some(entry => entry.id === destination));
        moveToCategory(tasks, item, destination);
      }
    }, task.id, ".task-title", undo);
    if (saved && moving) {
      collapsedCategories.delete(destination);
      searchCategories.delete(destination);
      filterTasks();
      const target = list.querySelector(`li[data-id="${task.id}"] .task-title`);
      if (target.closest("[hidden]")) {
        if (task.done) showCompleted = true;
        resetSearch();
      }
      target.focus();
    }
  };
  editor.prepend(input);
  editor.append(submit, cancel);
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

function moveToCategory(tasks, task, categoryId) {
  const previousParent = task.parentId;
  const destination = tasks.filter(item => inCategory(item, categoryId)).sort(compareTasks);
  delete task.parentId;
  if (categoryId) task.categoryId = categoryId;
  else delete task.categoryId;
  // Preserve the destination's manual order and append within the task's completion group.
  destination.push(task);
  destination.forEach((item, index) => { item.position = index; });
  updateParents(tasks, previousParent);
}

function moveTask(items, categoryId, taskId, direction, neighborId) {
  const tasks = items.filter(task => inCategory(task, categoryId)).sort(compareTasks);
  const index = tasks.findIndex(task => task.id === taskId);
  const target = tasks[index + direction];
  requireUnchanged(index >= 0 && target && target.id === neighborId && target.done === tasks[index].done);
  [tasks[index], tasks[index + direction]] = [target, tasks[index]];
  tasks.forEach((task, position) => { task.position = position; });
}

function addCategoryTask(tasks, categoryId, title, dueBy, details = {}) {
  appendItem(tasks, { title, done: false, categoryId: categoryId || undefined, dueBy: dueBy || undefined, ...details });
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
    const dueBy = taskDue.value;
    const details = taskDue.details();
    if (await save((tasks, categories) => {
      requireUnchanged(!id || categories.some(entry => entry.id === id));
      addCategoryTask(tasks, id, title, dueBy, details);
    })) {
      const wasCollapsed = collapsedCategories.delete(id);
      if (search.value) resetSearch();
      else if (wasCollapsed) filterTasks();
      list.querySelector(`[data-category="${id}"] .category-add input`)?.focus();
    } else {
      categoryTaskDrafts.set(id, title);
    }
  });
  const taskDue = dueControl(taskForm);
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
      if (await save((_, categories) => {
        const item = categories.find(item => item.id === id);
        requireUnchanged(item);
        editField(item, category, "name", name);
      })) {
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
        button.onclick = () => save(store => moveTask(store, id, task.id, direction, tasks[index + direction]?.id), task.id,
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
  if (name && await save((_, categories) => appendItem(categories, { name }))) {
    field.value = "";
    resetSearch();
    newCategory.textContent = "+ New category";
    setPanel(categoryCreate, newCategory, false, true);
    newCategory.focus();
  }
};

function render() {
  const { tasks, categories } = board;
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
    row.dataset.assignee = task.assignee || "";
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
    if (task.dueBy) {
      const badge = document.createElement("time");
      badge.dateTime = task.dueBy;
      badge.className = "due-label";
      title.append(badge);
      describeDue(badge, task);
    }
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
      return save(store => updateTree(store, task, action), focusId, ".task-options", undo);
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
    appendMember(content, task);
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
        if (search.value.trim() || mineOnly) searchFolds.set(task.id, open);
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
        const dueBy = subDue.value || undefined;
        const details = subDue.details();
        if (await save(store => updateTree(store, task, "add", value, dueBy, details))) {
          ancestors.forEach(id => expanded.add(id));
          collapsedCategories.delete(categoryId);
          resetSearch();
          list.querySelector(`li[data-id="${task.id}"]`)?.querySelector(selector)?.focus();
        }
      };
      editor.append(input, submit);
      const subDue = dueControl(editor);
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
  if (!calendar.hidden) renderCalendar();
}

async function save(operation, focusId, selector = ".task-options", undo) {
  if (saving || loading || !board) return false;
  saving = true;
  try {
    await saveBoard(operation, undo);
    status.textContent = "";
    dismissUndo();
    if (undo) {
      undoEntry = undo;
      const repeated = undo.before.some(item => item.repeat && !item.done &&
        board.tasks.some(next => next.id === item.id && next.dueBy !== item.dueBy));
      undoMessage.textContent = repeated && undo.message === "Task completed." ? "Next occurrence scheduled." : undo.message;
      undoBar.hidden = false;
      undoTimer = setTimeout(dismissUndo, 10000);
    }
    render();
    if (focusId != null) {
      const target = list.querySelector(`li[data-id="${focusId}"] ${selector}`);
      if (target && !target.disabled && !target.closest("[hidden]")) target.focus();
      else if (undo) undoButton.focus();
      else if (target?.disabled) target.closest(".task-order")?.querySelector("button:not(:disabled)")?.focus();
    } else if (undo) {
      undoButton.focus();
    }
    return true;
  } catch (error) {
    showFailure(error);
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
  const dueBy = quickDue.value;
  const details = quickDue.details();
  if (await save(store => addCategoryTask(store, 0, title, dueBy, details)) && field.value === previous && quickDue.value === dueBy) {
    field.value = "";
    quickDue.resetDetails();
    quickDue.value = "";
    quickDue.oninput();
    const wasCollapsed = collapsedCategories.delete(0);
    if (search.value) resetSearch();
    else if (wasCollapsed) filterTasks();
    field.focus();
  }
};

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
    const hasDraft = field.value || quickDue.value || dayInput.value || categoryCreate.querySelector("input").value ||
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

// Dates are civil days. Avoid parsing ISO strings as UTC midnight.
function dayKey(date) {
  return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")].join("-");
}

function asDay(key) {
  return new Date(key + "T12:00:00");
}

function validDate(key) {
  return typeof key === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(key) &&
    key >= "0001-01-01" && dayKey(asDay(key)) === key;
}

const shortDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const fullDay = new Intl.DateTimeFormat("en-GB", { dateStyle: "full" });
const monthName = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });

function dueControl(container, initial = "", editing = false, task = {}) {
  const host = container.querySelector(".row") || container;
  const calendarEntry = container.id === "day-add";
  const panel = document.createElement("div");
  const label = document.createElement("label");
  const input = document.createElement("input");
  const clear = document.createElement("button");
  const toggle = document.createElement("button");
  panel.className = "due-panel";
  input.type = "date";
  input.min = "0001-01-01";
  input.max = "9999-12-31";
  input.value = initial;
  label.append("Due by", input);
  clear.type = toggle.type = "button";
  clear.textContent = "Clear";
  clear.className = toggle.className = "quiet-button";
  toggle.textContent = "Details";
  if (!calendarEntry) panel.append(label, clear);
  const fields = document.createElement("div");
  fields.className = "schedule-fields";
  panel.append(fields);
  let repeat, every, remind, early, assign;
  const removeTime = document.createElement("button");
  removeTime.type = "button";
  removeTime.className = "quiet-button";
  removeTime.textContent = "Clear reminder";
  removeTime.onclick = () => {
    remind.value = "";
    early.selectedIndex = 0;
    update();
    remind.focus();
  };
  const choices = document.createElement("div");
  choices.className = "member-choices";
  function markChoice() {
    for (const choice of choices.children) {
      choice.setAttribute("aria-pressed", String(choice.value === assign.value));
    }
  }
  function build() {
    if (repeat) return;
    fields.innerHTML = `
      <label class="repeat-line">Repeat <select aria-label="Repeat">
        <option value="">Never</option><option value="day">Daily</option>
        <option value="week">Weekly</option><option value="month">Monthly</option>
        <option value="year">Yearly</option></select></label>
      <label hidden>Every <input type="number" min="1" max="365" value="1" aria-label="Repeat interval"><span></span></label>
      <label>Remind <input type="time" aria-label="Reminder time"></label>
      <label hidden>When <select aria-label="Reminder day"><option>On due date</option><option>Day before</option></select></label>
      <label hidden>Assign to <select aria-label="Assign to"></select></label>`;
    [repeat, every, remind, early, assign] = fields.querySelectorAll("input,select");
    early.parentElement.after(removeTime);
    fields.append(choices);
    assign.onchange = markChoice;
    repeat.value = task.repeat || "";
    every.value = task.every || 1;
    remind.value = task.remind || "";
    early.selectedIndex = task.early ? 1 : 0;
    every.oninput = input.onchange = repeat.onchange = remind.oninput = update;
    update();
    populate();
  }
  function populate() {
    if (!assign) return;
    const value = assign.value || task.assignee || "";
    assign.replaceChildren(new Option("Unassigned", ""));
    choices.replaceChildren();
    for (const person of members) {
      assign.add(new Option(memberName(person), person.id));
      const choice = document.createElement("button");
      choice.type = "button";
      choice.title = "Assign to " + memberName(person);
      choice.setAttribute("aria-label", choice.title + ", colour " + person.colour);
      choice.value = person.id;
      choice.append(memberIcon(person));
      choice.onclick = () => {
        assign.value = assign.value === person.id ? "" : person.id;
        markChoice();
      };
      choices.append(choice);
    }
    assign.value = value;
    assign.parentElement.hidden = !members.length;
    markChoice();
  }
  function update() {
    every.parentElement.hidden = !repeat.value;
    every.required = Boolean(repeat.value);
    every.disabled = !repeat.value;
    every.nextElementSibling.textContent = repeat.value + (Number(every.value) === 1 ? "" : "s");
    removeTime.hidden = early.parentElement.hidden = !remind.value;
    input.required = !calendarEntry && Boolean(repeat.value || remind.value);
  }
  input.populate = populate;
  input.details = () => {
    if (!repeat) return {};
    return {
      repeat: repeat.value || undefined, every: repeat.value ? Number(every.value) : undefined,
      anchor: repeat.value ? (task.dueBy === input.value && task.anchor || Number((calendarEntry ? selectedDay : input.value).slice(-2))) : undefined,
      remind: remind.value || undefined, early: remind.value && early.selectedIndex === 1 || undefined,
      assignee: assign.value || undefined
    };
  };
  input.resetDetails = () => {
    if (!repeat) return;
    repeat.value = remind.value = assign.value = "";
    early.selectedIndex = 0;
    every.value = 1;
    markChoice();
    update();
  };
  if (editing) build();
  if (!editing) {
    host.classList.add("date-enabled");
    host.insertBefore(toggle, calendarEntry ? null : host.querySelector("button"));
    toggle.onclick = () => {
      build();
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) (calendarEntry ? repeat : input).focus();
      else if (calendarEntry || !assign.value) input.resetDetails();
    };
  }
  host.append(panel);
  input.oninput = () => {
    clear.hidden = !input.value;
    panel.hidden = !editing && !input.value && !assign?.value && document.activeElement !== input;
    toggle.setAttribute("aria-expanded", String(!panel.hidden));
    toggle.hidden = Boolean(input.value || assign?.value);
  };
  clear.onclick = () => {
    input.value = "";
    if (repeat) { repeat.value = remind.value = ""; update(); }
    input.blur();
    input.oninput();
    (editing ? input : toggle).focus();
  };
  input.oninput();
  return input;
}

function describeDue(badge, task) {
  const today = dayKey(new Date());
  const date = asDay(task.dueBy);
  const overdue = !task.done && task.dueBy < today;
  const year = task.dueBy.slice(0, 4);
  const text = task.dueBy === today ? "today" :
    shortDay.format(date) + (year === today.slice(0, 4) ? "" : " " + year);
  badge.textContent = (overdue ? "Overdue · " : "Due ") + text;
  if (task.repeat) {
    const frequency = { day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" };
    badge.textContent += " · ↻ " + (task.every === 1 ? frequency[task.repeat] : "Every " + task.every + " " + task.repeat + "s");
  }
  if (task.remind) badge.textContent += " · " + task.remind + (task.early ? " day before" : "");
  badge.classList.toggle("late", overdue);
  badge.parentElement.setAttribute("aria-label", (task.done ? "Completed. " : "") +
    "Edit " + task.title + ", " + badge.textContent);
}

const quickDue = dueControl(form);
const calendar = document.querySelector("#calendar");
const viewToggle = document.querySelector("#view-toggle");
const dayForm = document.querySelector("#day-add");
const dayInput = dayForm.querySelector("input");
const calendarDetails = dueControl(dayForm);
const agenda = document.querySelector("#agenda");
const days = document.querySelector("#days");
let selectedDay = dayKey(new Date());

function showCalendar(open) {
  closeOpenRow?.();
  calendar.hidden = !open;
  document.querySelector("#list-view").hidden = open;
  newCategory.hidden = open;
  viewToggle.textContent = open ? "List" : "Calendar";
  viewToggle.setAttribute("aria-expanded", String(open));
  if (open) renderCalendar();
  else agenda.replaceChildren();
}

function resetCalendar() {
  selectedDay = dayKey(new Date());
  dayForm.reset();
  calendarDetails.resetDetails();
  calendarDetails.oninput();
  quickDue.oninput();
  agenda.replaceChildren();
  days.replaceChildren();
  showCalendar(false);
}

viewToggle.onclick = () => showCalendar(calendar.hidden);
function selectDay(key) {
  if (saving || !validDate(key)) return;
  selectedDay = key;
  renderCalendar();
}

function moveMonth(offset) {
  const date = asDay(selectedDay);
  const day = date.getDate();
  date.setMonth(date.getMonth() + offset + 1, 0);
  date.setDate(Math.min(day, date.getDate()));
  selectDay(dayKey(date));
}
document.querySelector("#previous-month").onclick = () => moveMonth(-1);
document.querySelector("#next-month").onclick = () => moveMonth(1);
document.querySelector("#today").onclick = () => selectDay(dayKey(new Date()));

dayForm.onsubmit = async event => {
  event.preventDefault();
  const title = dayInput.value.trim();
  const dueBy = selectedDay;
  const details = calendarDetails.details();
  if (title && await save(tasks => addCategoryTask(tasks, 0, title, dueBy, details))) {
    if (dayInput.value.trim() === title) {
      dayInput.value = "";
      calendarDetails.resetDetails();
      calendarDetails.oninput();
    }
    dayInput.focus();
  }
};

function openScheduledTask(task, parents, categoryId) {
  showCalendar(false);
  resetSearch();
  if (mineOnly && task.assignee !== userId) setMine(false);
  if (task.done || parents.some(parent => parent.done)) showCompleted = true;
  collapsedCategories.delete(categoryId);
  for (const parent of parents) expanded.add(parent.id);
  filterTasks();
  const button = list.querySelector(`li[data-id="${task.id}"] .task-title`);
  button.focus();
  button.click();
}

function renderCalendar() {
  const today = dayKey(new Date());
  const date = asDay(selectedDay);
  const month = selectedDay.slice(0, 7);
  const scheduled = new Map();
  for (const task of board.tasks) {
    if (mineOnly && task.assignee !== userId) continue;
    if (!task.dueBy?.startsWith(month)) continue;
    if (!scheduled.has(task.dueBy)) scheduled.set(task.dueBy, []);
    scheduled.get(task.dueBy).push(task);
  }
  document.querySelector("#month-label").textContent = monthName.format(date);
  document.querySelector("#day-label").textContent = fullDay.format(date);
  document.querySelector("#previous-month").disabled = month === "0001-01";
  document.querySelector("#next-month").disabled = month === "9999-12";
  days.replaceChildren();
  date.setDate(1);
  while (dayKey(date).startsWith(month)) {
    const key = dayKey(date);
    const entries = scheduled.get(key) || [];
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = date.getDate();
    button.setAttribute("aria-pressed", String(key === selectedDay));
    if (key === today) button.setAttribute("aria-current", "date");
    if (date.getDate() === 1) button.style.gridColumnStart = (date.getDay() + 6) % 7 + 1;
    const pending = entries.filter(task => !task.done).length;
    button.setAttribute("aria-label", fullDay.format(date) + ", " + pending + " open, " +
      (entries.length - pending) + " completed");
    if (entries.length) {
      const count = document.createElement("span");
      count.textContent = pending || "✓";
      count.className = pending && key < today ? "late" : "";
      button.append(count);
    }
    button.onclick = () => {
      selectDay(key);
      days.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    };
    days.append(button);
    date.setDate(date.getDate() + 1);
  }

  const items = scheduled.get(selectedDay) || [];
  const byTask = new Map(board.tasks.map(task => [task.id, task]));
  const categories = new Map(board.categories.map(category => [category.id, category.name]));
  agenda.replaceChildren();
  document.querySelector("#day-empty").hidden = items.length > 0;
  for (const task of items.sort(compareTasks)) {
    const parents = [];
    let root = task;
    while (root.parentId) {
      root = byTask.get(root.parentId);
      parents.unshift(root);
    }
    const row = document.createElement("li");
    row.className = "task-content";
    row.dataset.done = Number(task.done);
    const check = document.createElement("button");
    check.className = "task-check";
    check.setAttribute("aria-label", (task.done ? "Reopen " : "Complete ") + task.title);
    check.onclick = () => save(tasks => updateTree(tasks, task, "toggle"), null, undefined,
      { message: task.done ? "Task reopened." : "Task completed." });
    const title = document.createElement("button");
    title.className = "task-title";
    title.textContent = task.title;
    const path = document.createElement("small");
    path.textContent = [categories.get(root.categoryId) || "Uncategorized",
      ...parents.map(parent => parent.title)].join(" › ");
    title.append(path);
    title.onclick = () => openScheduledTask(task, parents, root.categoryId || 0);
    row.append(check, title);
    appendMember(row, task);
    agenda.append(row);
  }
}

let lastToday = dayKey(new Date());
function refreshDates() {
  const today = dayKey(new Date());
  if (!board || lastToday === today) return;
  lastToday = today;
  const tasks = new Map(board.tasks.map(task => [task.id, task]));
  for (const badge of list.querySelectorAll(".due-label")) {
    describeDue(badge, tasks.get(Number(badge.closest("li").dataset.id)));
  }
  if (!calendar.hidden) renderCalendar();
}
document.addEventListener("visibilitychange", refreshDates);
setInterval(refreshDates, 60000);

// Advance on a calendar boundary, preserving the original day after short months.
function nextOccurrence(task, today = dayKey(new Date())) {
  const start = asDay(task.dueBy);
  const limit = asDay(today);
  const next = asDay(task.dueBy);
  if (task.repeat === "month" || task.repeat === "year") {
    const months = task.every * (task.repeat === "year" ? 12 : 1);
    const elapsed = (limit.getFullYear() - start.getFullYear()) * 12 + limit.getMonth() - start.getMonth();
    let step = Math.max(1, Math.floor(elapsed / months));
    do {
      next.setTime(start.getTime());
      next.setMonth(start.getMonth() + months * step++ + 1, 0);
      next.setDate(Math.min(next.getDate(), task.anchor));
    } while (next <= limit);
  } else {
    const days = task.every * (task.repeat === "week" ? 7 : 1);
    const elapsed = Math.round((limit - start) / 86400000);
    next.setDate(start.getDate() + days * Math.max(1, Math.floor(elapsed / days) + 1));
  }
  if (!validDate(dayKey(next))) throw Error("The next occurrence is outside the supported date range.");
  return dayKey(next);
}

function advanceTask(tasks, item) {
  const next = nextOccurrence(item);
  const shift = Math.round((asDay(next) - asDay(item.dueBy)) / 86400000);
  item.dueBy = next;
  function reset(task) {
    task.done = false;
    delete task.completedBy;
    for (const child of tasks.filter(entry => entry.parentId === task.id)) {
      if (child.repeat) continue;
      if (child.dueBy) {
        const date = asDay(child.dueBy);
        date.setDate(date.getDate() + shift);
        child.dueBy = dayKey(date);
      }
      reset(child);
    }
  }
  reset(item);
}

function memberName(person) {
  return person.letter + (person.id === userId ? " · You" : person.email ? " · " + person.email : "");
}

function memberIcon(person) {
  const icon = document.createElement("span");
  icon.className = "member-icon";
  icon.textContent = person.letter;
  icon.style.backgroundColor = person.colour;
  const [r, g, b] = person.colour.slice(1).match(/../g).map(hex => parseInt(hex, 16));
  icon.style.color = r * .299 + g * .587 + b * .114 > 145 ? "#102018" : "white";
  return icon;
}

function appendMember(container, task) {
  for (const [id, prefix] of [[task.assignee, "Assigned to "], [task.done && task.completedBy, "Completed by "]]) {
    const person = members.find(entry => entry.id === id);
    if (!person) continue;
    const icon = memberIcon(person);
    icon.title = prefix + memberName(person);
    icon.setAttribute("aria-label", icon.title);
    if (prefix === "Completed by ") icon.classList.add("finished-by");
    container.append(icon);
  }
}

function setMine(value) {
  mineOnly = value;
  document.querySelector("#mine").setAttribute("aria-pressed", String(value));
  searchFolds.clear();
  if (board) {
    filterTasks();
    if (!calendar.hidden) renderCalendar();
  }
}
document.querySelector("#mine").onclick = () => setMine(!mineOnly);
