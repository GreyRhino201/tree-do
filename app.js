const add = document.querySelector("#new-task");
const taskDialog = document.querySelector("#task-dialog");
const list = document.querySelector("#tasks");
const newCategory = document.querySelector("#new-category");
const categoryCreate = document.querySelector("#category-create");
const status = document.querySelector("#status");
const search = document.querySelector("#search");
const searchToggle = document.querySelector("#search-toggle");
const searchField = document.querySelector("#search-field");
const clearSearch = document.querySelector("#clear-search");
const searchStatus = document.querySelector("#search-status");
const completedToggle = document.querySelector("#completed-toggle");
const undoBar = document.querySelector("#undo-bar");
const undoMessage = document.querySelector("#undo-message");
const undoButton = document.querySelector("#undo");
let showCompleted = false;
let undoEntry;
let undoTimer;
let closeOpenRow;
let board;
let members = [];
let planning = false;
const priorities = ["Low", "Medium", "High", "Urgent"];
const filters = document.querySelector("#filters");
const filterToggle = document.querySelector("#filter-toggle");
const sortOrder = document.querySelector("#sort-order");
const priorityFilter = document.querySelector("#priority-filter");
const dueFilter = document.querySelector("#due-filter");
const sourceFilter = document.querySelector("#source-filter");
const mine = document.querySelector("#mine");
const planButton = document.querySelector("#plan-day");
let saving = false;
const expanded = new Set();
const categoryNames = new Map();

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
  if (currentList === "day") return renderDay();
  const filtered = filtering();
  const query = normalize(search.value.trim());
  const blockCount = renderBlockCategory(query);
  const words = query.split(/\s+/);
  let count = 0;
  let categories = 0;
  function matches(row, terms) {
    const branch = row.querySelector(":scope > .task-branch");
    const children = branch?.firstElementChild;
    const descendantMatches = children ? [...children.children].map(child => matches(child, terms)).some(Boolean) : false;
    const title = query ? normalize(row.dataset.title) : "";
    const titleMatches = matchesFilters(row.dataset) && terms.every(word => title.includes(word));
    if (query && titleMatches) count++;
    if (children) {
      const id = Number(row.dataset.id);
      const open = query || filtered ? searchFolds.get(id) ?? descendantMatches : expanded.has(id);
      if (children.childElementCount) setPanel(branch, row.querySelector(".task-fold"), open);
      else branch.hidden = true;
    }
    row.hidden = (!titleMatches && !descendantMatches) ||
      (!query && !showCompleted && row.dataset.done === "1");
    return !row.hidden;
  }
  for (const section of list.children) {
    const rows = section.querySelector(".category-tasks");
    const collapsed = query || filtered ? searchCategories : collapsedCategories;
    setPanel(rows, section.querySelector(".category-fold"), !collapsed.has(Number(section.dataset.category)));
    const name = normalize(rows.getAttribute("aria-label"));
    const terms = words.filter(word => !name.includes(word));
    const visible = [...rows.children].map(row => matches(row, terms)).some(Boolean);
    section.hidden = Boolean((filtered || (query && terms.length)) && !visible);
    if (!section.hidden) categories++;
  }
  const done = list.querySelectorAll('li[data-done="1"]').length;
  completedToggle.hidden = !done || Boolean(query);
  completedToggle.textContent = `Show completed (${done})`;
  completedToggle.setAttribute("aria-label", `${showCompleted ? "Hide" : "Show"} completed tasks (${done})`);
  completedToggle.setAttribute("aria-pressed", String(showCompleted));
  document.querySelector("#result-count").textContent = query ? String(count + blockCount) : "";
  updateSearchLabel();
  searchStatus.classList.toggle("visually-hidden", Boolean(query && (categories || blockCount)));
  searchStatus.hidden = !board || (!query && (!filtered || categories > 0));
  if (blockCount && query) {
    searchStatus.textContent = count + " matching tasks · " + blockCount + " calendar entries";
    return;
  }
  searchStatus.textContent = !categories ? (filtered && !query ? "No matches. Try clearing filters." : "No matches. Try fewer words.") :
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

function updateSearchLabel() {
  clearSearch.setAttribute("aria-label", search.value ? "Clear search" : "Close search");
}

function showSearch(open, animate = true) {
  setPanel(searchField, searchToggle, open, animate);
  searchToggle.title = open ? "Close search" : "Search tasks";
  searchToggle.setAttribute("aria-label", searchToggle.title);
  if (open) {
    closeFilters();
    closeOpenRow?.();
    search.focus();
  } else {
    resetSearch();
    if (animate) searchToggle.focus({ preventScroll: true });
  }
}

searchToggle.onclick = () => showSearch(searchToggle.getAttribute("aria-expanded") !== "true");
clearSearch.onclick = () => {
  if (!search.value) return showSearch(false);
  resetSearch();
  search.focus();
};
search.oninput = () => {
  const scrolled = search.closest(".task-search").getBoundingClientRect().top <= 0;
  updateSearch();
  if (scrolled) search.closest(".task-search").scrollIntoView?.({ block: "start" });
};
document.addEventListener("keydown", event => {
  if (!board || loading || settingsOpen || document.querySelector("dialog[open]")) return;
  if (!filters.hidden) return;
  if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key === "/" && !event.target.matches("input, textarea, select, [contenteditable]")) {
    event.preventDefault();
    if (!calendar.hidden) showCalendar(false);
    showSearch(true);
  } else if (event.key === "Escape" && searchToggle.getAttribute("aria-expanded") === "true" &&
    (event.target === document.body || searchField.contains(event.target) || event.target === searchToggle)) {
    event.preventDefault();
    showSearch(false);
  } else if (event.target === search && event.key === "Enter") {
    search.blur();
  }
});
document.addEventListener("pointerdown", event => {
  if (!event.target.closest(".actions-open > .task-surface")) closeOpenRow?.();
});
completedToggle.onclick = () => {
  showCompleted = !showCompleted;
  configureFilters();
  filterTasks();
};

function appendItem(items, item) {
  // Daily picks reference task IDs. Avoid reusing a deleted task’s ID.
  const id = items.reduce((max, entry) => Math.max(max, entry.id), item.title ? Date.now() : 0) + 1;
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
    if (open) complete.focus({preventScroll:true});
  };
  actions.parentElement.addEventListener("keydown", event => {
    if (event.key === "Escape" && !actions.inert) {
      close();
      options.focus({preventScroll:true});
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
    startTaskHold(event, row, () => {
      clearDrag();
      suppressClick = true;
    });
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

function sameField(a,b) {
  return a===b || (Array.isArray(a) && Array.isArray(b) &&
    a.length===b.length && a.every((value,i)=>value===b[i]));
}

function editField(item, original, key, value) {
  if (sameField(value,original[key])) return;
  requireUnchanged(sameField(item[key],original[key]) || sameField(item[key],value));
  if (value === undefined) delete item[key];
  else item[key] = value;
}

function updateTree(tasks, original, action, title, dueBy, details = {}, scope = currentList, snapshot = sourceBoard(scope)) {
  const id = original.id;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const task = byId.get(id);
  requireUnchanged(task);
  const childrenOf = parent => tasks.filter(child => child.parentId === parent.id);
  function changeBranch(item, done) {
    // Never delete an unseen child or toggle someone else's new work.
    const before = snapshot.tasks.find(entry => entry.id === item.id);
    requireUnchanged(before && before.parentId === item.parentId);
    if (action === "delete") requireUnchanged(JSON.stringify(before) === JSON.stringify(item));
    else requireUnchanged(before.done === item.done && before.dueBy === item.dueBy &&
      before.repeat === item.repeat && before.every === item.every &&
      before.categoryId===item.categoryId && sameField(before.scheduleDays,item.scheduleDays) &&
      before.assignee===item.assignee && JSON.stringify(before.rotation)===JSON.stringify(item.rotation));
    const children = childrenOf(item);
    requireUnchanged(children.length === snapshot.tasks.filter(entry => entry.parentId === item.id).length);
    for (const child of children) changeBranch(child, done);
    if (action === "delete") tasks.splice(tasks.indexOf(item), 1);
    else {
      item.done = done;
      if (done && !before.done && scope === "family") item.completedBy = userId;
      if (!done) delete item.completedBy;
      if (done && !before.done && item.repeat) advanceTask(tasks, item, scope);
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
  updateParents(tasks, task.parentId, scope);
}

function updateParents(tasks, parentId, scope) {
  while (parentId != null) {
    const parent = tasks.find(item => item.id === parentId);
    const children = tasks.filter(item => item.parentId === parentId);
    parentId = parent.parentId;
    if (children.length) {
      const wasDone = parent.done;
      parent.done = children.every(item => item.done);
      if (!parent.done) delete parent.completedBy;
      if (!wasDone && parent.done) {
        if (scope === "family") parent.completedBy = userId;
        if (parent.repeat) advanceTask(tasks, parent, scope);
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
  }, null, undefined, undefined, entry.scope).then(saved => {
    if (saved) status.textContent = "Change undone.";
  });
};

function validateBoard(data) {
  if (!Array.isArray(data?.tasks) || !Array.isArray(data.categories)) throw new Error("Invalid task list");
  const categories = new Map();
  for (const category of data.categories) {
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
    if (task.notes != null) {
      if (typeof task.notes !== "string" || task.notes.length>4000) throw Error("Invalid notes");
      if (task.notes.trim()) clean.notes = task.notes.trim();
    }
    if (task.priority != null) {
      if (!priorities.includes(task.priority)) throw Error("Invalid priority");
      clean.priority = task.priority;
    }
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
    if (task.scheduleDays != null) {
      const days = task.scheduleDays;
      const max = task.repeat==="week" ? 7 : task.repeat==="month" ? 31 : 0;
      if (!Array.isArray(days) || !days.length || task.every!==1 || days.length>max ||
          new Set(days).size!==days.length || days.some(d=>!Number.isInteger(d) || d<1 || d>max))
        throw Error("Invalid schedule days");
      clean.scheduleDays = [...days].sort((a,b)=>a-b);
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
    if (task.rotation != null) {
      if (!task.repeat || !Array.isArray(task.rotation) || task.rotation.length<2 ||
          !task.rotation.includes(clean.assignee) || new Set(task.rotation).size!==task.rotation.length ||
          !task.rotation.every(id=>typeof id==="string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
        throw Error("Invalid rotation");
      }
      clean.rotation = [...task.rotation];
    }
    if (task.parentId != null) clean.parentId = task.parentId;
    if (task.categoryId != null) {
      if (task.parentId != null || !categories.has(task.categoryId)) throw new Error("Invalid task category");
      clean.categoryId = task.categoryId;
    }
    if (task.position != null) {
      if (!Number.isSafeInteger(task.position) || task.position < 0 || task.parentId != null) {
        throw new Error("Invalid task position");
      }
      clean.position = task.position;
    }
    if (task.parentId != null && task.childPosition != null) {
      if (!Number.isSafeInteger(task.childPosition) || task.childPosition < 0) throw Error("Invalid subtask position");
      clean.childPosition = task.childPosition;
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
  const result = { tasks: [...byId.values()], categories: [...categories.values()] };
  if (data.blocks != null) result.blocks = readBlocks(data.blocks);
  if (data.myDay && validDate(data.myDay.date) && Array.isArray(data.myDay.picks)) {
    result.myDay = { date: data.myDay.date, picks: data.myDay.picks.filter(key => typeof key === "string") };
  }
  return result;
}

for (const toggle of document.querySelectorAll(".settings-toggle")) {
  const panel = document.getElementById(toggle.getAttribute("aria-controls"));
  toggle.onclick = () => setPanel(panel, toggle, toggle.getAttribute("aria-expanded") !== "true", true);
}

function resetView() {
  categoryNames.clear();
  expanded.clear();
  collapsedCategories.clear();
  searchCategories.clear();
  searchFolds.clear();
  dismissUndo();
}

function closeTaskDialog() {
  taskDialog.close();
  taskDialog.querySelector("form")?.remove();
}

document.querySelector("#task-close").onclick = () => {
  if (!saving) closeTaskDialog();
};
taskDialog.oncancel = event => {
  event.preventDefault();
  if (!saving) closeTaskDialog();
};

function openTaskDialog({ task, parent, categoryId = 0, scope = currentList === "day" ? "personal" : currentList } = {}) {
  if (saving || loading || !board || taskDialog.open) return;
  closeOpenRow?.();
  const source = sourceBoard(scope);
  const inDay = currentList === "day";
  const initial = task || { categoryId, dueBy: inDay ? dayKey(new Date()) : calendar.hidden ? undefined : selectedDay,
    assignee: inDay && dayPerson ? dayPerson : mine.checked ? userId : undefined };
  const chore = scope==="family" && !parent && source.categories.some(c=>c.id===initial.categoryId && isChores(c));
  const kind = chore ? "chore" : parent ? "subtask" : "task";
  const saveLabel = task ? "Save" : chore ? "Add chore" : "Add task";
  document.querySelector("#task-dialog-title").textContent = (task ? "Edit " : "New ") + kind;
  const editor = document.createElement("form");
  const input = document.createElement("input");
  const submit = document.createElement("button");
  const cancel = document.createElement("button");
  editor.className = chore ? "title-editor chore-editor" : "title-editor";
  if (parent) {
    const context = document.createElement("small");
    context.textContent = "Under " + parent.title;
    editor.append(context);
  }
  if (inDay) {
    const origin = document.createElement("small");
    origin.textContent = scope === "family" ? "Family · Shared task" : "Personal · Only you";
    editor.append(origin);
  }
  const due = dueControl(editor, initial, scope === "family" ? members : [], chore);
  const priority = document.createElement("select");
  priority.id = "task-priority";
  priority.add(new Option("None", ""));
  for (const name of priorities) priority.add(new Option(name));
  priority.value = initial.priority || "";
  const priorityLabel = document.createElement("label");
  priorityLabel.append("Priority", priority);
  due.closest(".due-panel").append(priorityLabel);
  const category = document.createElement("select");
  if (!chore && !parent && (source.categories.length || task?.parentId != null)) {
    const label = document.createElement("label");
    label.className = "task-category";
    label.append("Category", category);
    if (initial.parentId != null) category.add(new Option("Keep under parent", ""));
    category.add(new Option("Uncategorized", "0"));
    for (const { id, name } of source.categories) category.add(new Option(name, String(id)));
    category.value = initial.parentId != null ? "" : String(initial.categoryId ?? 0);
    editor.append(label);
    if (initial.parentId != null) {
      const note = document.createElement("small");
      note.textContent = "Choosing a category moves this subtask out of its parent.";
      note.hidden = true;
      category.onchange = () => { note.hidden = category.value === ""; };
      editor.append(note);
    }
  }
  document.querySelector("#task-expand").hidden = Boolean(task);
  const getTitle = task ? () => input.value.trim() : setupQuickEntry({
    editor, input, due, priority, category, initial,
    people: scope === "family" ? members : [], categories: parent || chore ? [] : source.categories
  });
  const notes = document.createElement("textarea");
  notes.id = "task-notes";
  notes.placeholder = "Notes";
  notes.setAttribute("aria-label","Task notes");
  notes.rows = 2;
  notes.maxLength = 4000;
  notes.value = task?.notes || "";
  (editor.querySelector(".entry-fields") || editor).append(notes);
  input.type = "text";
  input.id = "task";
  input.value = task?.title || "";
  if (chore) input.placeholder = "Chore name";
  else if (!input.placeholder) input.placeholder = "Task name";
  input.maxLength = 200;
  input.required = true;
  input.setAttribute("aria-label", chore ? "Chore name" : "Task name");
  submit.textContent = saveLabel;
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.onclick = closeTaskDialog;
  const error = document.createElement("div");
  error.setAttribute("role", "alert");
  const actions = document.createElement("footer");
  actions.append(cancel, submit);
  editor.onsubmit = async event => {
    event.preventDefault();
    if (saving || loading) return;
    const title = getTitle();
    if (!title) {
      error.textContent = "Enter a task name.";
      return;
    }
    const destination = chore ? initial.categoryId : Number(category.value);
    const moving = task && category.value !== "" && !inCategory(task, destination);
    const details = { ...due.details(), priority: priority.value || undefined, notes: notes.value.trim() || undefined };
    if (details.scheduleDays?.length===0) {
      error.textContent = "Choose at least one day.";
      if (editor.querySelector(".entry-fields")?.hidden) document.getElementById("task-expand").click();
      return;
    }
    if (details.rotation && details.rotation.length<2) {
      error.textContent = "Choose at least two people or turn off Rotate.";
      return;
    }
    if (task && !moving && title === task.title && due.value === (task.dueBy || "") &&
        Object.keys(details).every(key => sameField(details[key],task[key]))) return closeTaskDialog();
    const undo = moving ? { message: "Moved to " + category.selectedOptions[0].text + "." } : undefined;
    const dueBy = due.value || undefined;
    error.textContent = "";
    editor.inert = true;
    submit.textContent = "Saving…";
    let savedId = task?.id;
    const saved = await save((tasks, categories, changed, next) => {
      if (!task) {
        if (parent) updateTree(tasks, parent, "add", title, dueBy, details);
        else {
          requireUnchanged(!destination || categories.some(entry => entry.id === destination));
          addCategoryTask(tasks, destination, title, dueBy, details);
        }
        savedId = tasks.at(-1).id;
        if (inDay && scope==="personal" && !dueBy) setPick(next, pickKey(scope, tasks.at(-1)), true);
        return;
      }
      const item = tasks.find(item => item.id === task.id);
      requireUnchanged(item);
      editField(item, task, "title", title);
      if (JSON.stringify(details.rotation)!==JSON.stringify(task.rotation) || details.assignee!==task.assignee) {
        requireUnchanged(JSON.stringify(item.rotation)===JSON.stringify(task.rotation) && item.assignee===task.assignee);
      }
      const timing = ["repeat","every","anchor","scheduleDays","remind","early"];
      if (timing.some(key=>!sameField(details[key],task[key])) || dueBy!==task.dueBy) {
        requireUnchanged(item.dueBy===task.dueBy && timing.every(key=>sameField(item[key],task[key])));
      }
      editField(item, task, "dueBy", dueBy);
      for (const [key, value] of Object.entries(details)) editField(item, task, key, value);
      if (moving) {
        requireUnchanged(item.categoryId === task.categoryId && item.parentId === task.parentId);
        requireUnchanged(!destination || categories.some(entry => entry.id === destination));
        moveToCategory(tasks, item, destination, scope);
      }
    }, null, undefined, undo, scope);
    if (!editor.isConnected) return;
    if (!saved) {
      editor.inert = false;
      submit.textContent = saveLabel;
      error.textContent = notice.textContent || "Couldn’t save. Try again.";
      return;
    }
    closeTaskDialog();
    const item = sourceBoard(scope).tasks.find(entry => entry.id === savedId);
    if (!task && !matchesFilters(item, scope)) {
      resetFilters();
      render();
    }
    if (inDay) {
      if (!task) resetSearch();
      return;
    }
    if (!calendar.hidden) {
      if (item.dueBy) return selectDay(item.dueBy);
      showCalendar(false);
    }
    const target = list.querySelector(`li[data-id="${savedId}"] .task-title`);
    if (!task || moving) {
      let root = item;
      while (root.parentId != null) {
        expanded.add(root.parentId);
        root = board.tasks.find(entry => entry.id === root.parentId);
      }
      collapsedCategories.delete(root.categoryId || 0);
      searchCategories.delete(root.categoryId || 0);
      if (item.done) showCompleted = true;
      if (!task || target.closest("[hidden]")) resetSearch();
      filterTasks();
    }
    if (!target.closest("[hidden]")) target.focus();
  };
  editor.prepend(input);
  editor.append(error, actions);
  taskDialog.append(editor);
  taskDialog.showModal();
  taskDialog.scrollTop = 0;
}

function isChores(category) {
  return category.name.trim().toLowerCase()==="chores";
}

function inCategory(task, id) {
  return task.parentId == null && (task.categoryId ?? 0) === id;
}

function compareTasks(a, b) {
  return Number(a.done) - Number(b.done) ||
    (a.position ?? a.childPosition ?? a.id) - (b.position ?? b.childPosition ?? b.id) || a.id - b.id;
}

function moveToCategory(tasks, task, categoryId, scope) {
  const previousParent = task.parentId;
  const destination = tasks.filter(item => inCategory(item, categoryId)).sort(compareTasks);
  delete task.parentId;
  delete task.childPosition;
  if (categoryId) task.categoryId = categoryId;
  else delete task.categoryId;
  // Preserve the destination's manual order and append within the task's completion group.
  destination.push(task);
  destination.forEach((item, index) => { item.position = index; });
  updateParents(tasks, previousParent, scope);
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
  const chores = currentList==="family" && isChores(category);
  if (chores) {
    section.id = "chores";
    addTask.setAttribute("aria-label","Add chore");
  }
  section.dataset.category = id;
  header.className = "category-heading";
  const fold = document.createElement("button");
  fold.type = "button";
  fold.className = "category-fold";
  fold.textContent = name;
  rows.id = "category-tasks-" + id;
  fold.setAttribute("aria-controls", rows.id);
  function showRows(open) {
    const collapsed = search.value.trim() || filtering() ? searchCategories : collapsedCategories;
    if (open) collapsed.delete(id);
    else collapsed.add(id);
    setPanel(rows, fold, open, true);
  }
  fold.onclick = () => showRows(fold.getAttribute("aria-expanded") !== "true");
  heading.append(fold);
  rule.className = "category-rule";
  header.append(heading, rule, addTask);
  if (!chores) header.append(edit);
  section.append(header);

  addTask.setAttribute("aria-haspopup", "dialog");
  addTask.onclick = () => openTaskDialog({ categoryId: id });

  edit.textContent = categoryNames.has(id) ? (id ? "Cancel" : "Done") : (id ? "Edit" : "Sort");
  edit.classList.add("category-edit");
  edit.setAttribute("aria-expanded", String(categoryNames.has(id)));
  edit.onclick = () => {
    if (saving) return;
    if (categoryNames.has(id)) categoryNames.delete(id);
    else {
      categoryNames.set(id, name);
      (search.value.trim() || filtering() ? searchCategories : collapsedCategories).delete(id);
    }
    const replacement = renderCategory(category, tasks, renderTask);
    closeOpenRow?.();
    section.replaceWith(replacement);
    filterTasks();
    replacement.querySelector(".category-edit").focus({ preventScroll: true });
  };
  if (categoryNames.has(id) && id) {
    const rename = categoryForm("Category name", categoryNames.get(id), "Save", async name => {
      categoryNames.delete(id);
      if (await save((_, categories) => {
        const item = categories.find(item => item.id === id);
        requireUnchanged(item);
        if (currentList==="family" && isChores({name})) throw Error("Chores already exists.");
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
    edit.hidden = !categoryNames.has(id) && (tasks.length < 2 || Boolean(sortOrder.value) || filtering());
  }

  rows.className = "category-tasks";
  rows.setAttribute("aria-label", name);
  const reordering = categoryNames.has(id) && !sortOrder.value && !filtering();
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
  if (open) categoryCreate.scrollIntoView?.({ block: "nearest" });
};
categoryCreate.onsubmit = async event => {
  event.preventDefault();
  const field = categoryCreate.querySelector("input");
  const name = field.value.trim();
  if (currentList==="family" && isChores({name})) {
    field.value = "";
    collapsedCategories.delete(board.categories.find(isChores).id);
    filterTasks();
    newCategory.click();
    document.getElementById("chores")?.scrollIntoView?.({block:"nearest"});
    return;
  }
  if (name && await save((_, categories) => appendItem(categories, { name }))) {
    field.value = "";
    resetSearch();
    if (filtering()) { resetFilters(); render(); }
    newCategory.textContent = "+ New category";
    setPanel(categoryCreate, newCategory, false, true);
    newCategory.focus();
  }
};

function render() {
  cancelTaskHold();
  if (currentList === "day") return renderDay();
  const { tasks, categories } = board;
  closeOpenRow?.();
  const byParent = new Map();
  for (const task of tasks) {
    const parent = task.parentId ?? null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(task);
  }
  for (const siblings of byParent.values()) {
    siblings.sort(displayOrder);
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
    row.dataset.title = [task.title,task.notes].filter(Boolean).join(" ");
    row.dataset.assignee = task.assignee || "";
    row.dataset.dueBy = task.dueBy || "";
    row.dataset.priority = task.priority || "";
    row.dataset.done = Number(task.done);
    surface.className = "task-surface";
    content.className = "task-content";
    actions.className = "task-actions";
    actions.inert = true;
    actions.setAttribute("aria-hidden", "true");
    title.className = "task-title";
    title.type = "button";
    fillTaskTitle(title,task);
    if (task.dueBy) {
      const badge = document.createElement("time");
      badge.dateTime = task.dueBy;
      badge.className = "due-label";
      title.append(badge);
      describeDue(badge, task);
    }
    title.setAttribute("aria-haspopup", "dialog");
    title.onclick = () => openTaskDialog({ task });
    options.className = "task-options";
    options.textContent = "⋯";
    options.setAttribute("aria-label", "Actions for " + task.title);
    options.setAttribute("aria-expanded", "false");
    complete.textContent = task.done ? "Reopen" : "Complete";
    remove.className = "task-delete";
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", "Delete " + task.title);
    const children = byParent.get(task.id) ?? [];
    remove.onclick = () => save(store => updateTree(store, task, "delete"), task.parentId, ".task-options",
      {message: children.length ? "Task and subtasks deleted." : "Task deleted."});
    const check = document.createElement("button");
    check.className = "task-check";
    check.type = "button";
    check.setAttribute("aria-label", complete.textContent + " " + task.title);
    bindCompletion(check, task, currentList);
    complete.onclick = check.onclick;
    surface.dataset.swipe = complete.textContent;
    surface.dataset.name = task.title;
    content.append(check, title);
    appendPriority(content, task);
    appendMember(content, task);
    if (children.length) {
      const progress = document.createElement("span");
      progress.className = "task-progress";
      const done = children.filter(child => child.done).length;
      progress.textContent = `${done}/${children.length}`;
      progress.title = `${done} of ${children.length} subtasks done`;
      const date = title.querySelector("time");
      if (date) {
        progress.textContent = " · " + progress.textContent;
        date.append(progress);
      } else content.append(progress);
    }
    labelTaskButton(title,task);
    content.append(options);
    actions.append(complete);
    if (!task.done) actions.append(rescheduleButton(task,currentList));
    actions.append(remove);
    surface.append(content, actions);
    enableSwipe(row, content, options, actions, complete);
    row.append(surface);

    if (depth < 2) {
      const fold = document.createElement("button");
      const branch = document.createElement("div");
      const nested = document.createElement("ul");
      fold.className = children.length ? "task-fold" : "task-fold empty";
      fold.type = "button";
      fold.setAttribute("aria-label", (children.length ? "Subtasks for " : "Add subtask to ") + task.title);
      branch.className = "task-branch";
      branch.id = "branch-" + task.id;
      if (!children.length) fold.setAttribute("aria-haspopup", "dialog");
      else fold.setAttribute("aria-controls", branch.id);
      fold.onclick = () => {
        if (!children.length) return openTaskDialog({ parent: task });
        const open = fold.getAttribute("aria-expanded") !== "true";
        if (search.value.trim() || filtering()) searchFolds.set(task.id, open);
        else if (open) expanded.add(task.id);
        else expanded.delete(task.id);
        setPanel(branch, fold, open, true);
      };
      if (children.length) content.prepend(fold);
      else {
        fold.title = "Add subtask";
        actions.prepend(fold);
      }
      nested.setAttribute("aria-label", "Subtasks for " + task.title);
      nested.append(...children.map(child => renderTask(child, depth + 1)));
      branch.append(nested);
      if (children.length) {
        const child = document.createElement("button");
        child.type = "button";
        child.className = "quiet-button";
        child.textContent = "+ Add subtask";
        child.setAttribute("aria-haspopup", "dialog");
        child.onclick = () => openTaskDialog({ parent: task });
        branch.append(child);
      }
      row.append(branch);
    }
    return row;
  }

  const roots = byParent.get(null) ?? [];
  const sections = [];
  if (!categories.length || roots.some(task => inCategory(task, 0))) {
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

// Serialize taps against the latest revision, but validate each branch against
// what the person actually saw when they tapped it.
const pendingChecks = new Map();
let completionError = "";

function bindCompletion(button, task, scope) {
  const key = scope + "/" + task.id;
  button.dataset.check = key;
  if (pendingChecks.has(key)) button.setAttribute("aria-busy", "true");
  button.onclick = () => {
    if (loading || pendingChecks.has(key)) return;
    closeOpenRow?.();
    button.setAttribute("aria-busy", "true");
    if (!pendingChecks.size) completionError = "";
    pendingChecks.set(key, {task, scope, snapshot: sourceBoard(scope)});
    flushActions();
  };
}

async function flushActions() {
  if (saving || loading) return;
  if (!pendingChecks.size) return resumeNavigation();
  const [key, pending] = pendingChecks.entries().next().value;
  const { task, scope, snapshot } = pending;
  const undo = { message: task.done ? "Task reopened." : "Task completed." };
  const saved = await save(tasks => updateTree(tasks, task, "toggle", undefined, undefined, {}, scope, snapshot),
    null, undefined, undo, scope);
  if (pendingChecks.get(key) !== pending) return;
  pendingChecks.delete(key);
  for (const button of document.querySelectorAll('[data-check="' + key + '"]')) button.removeAttribute("aria-busy");
  if (!saved) completionError = task.title + " — " + notice.textContent;
  // A later successful check must not hide a failure earlier in this batch.
  if (!pendingChecks.size && completionError) {
    queuedTab = null;
    showFailure(new Error(completionError));
  }
}

async function save(operation, focusId, selector = ".task-options", undo, scope = currentList === "day" ? "personal" : currentList) {
  if (saving || loading || !board) return false;
  saving = true;
  try {
    const keyboardAction = document.activeElement?.matches("button:focus-visible");
    await saveBoard(operation, undo, scope);
    status.textContent = "";
    dismissUndo();
    if (undo) {
      undoEntry = undo;
      const repeated = undo.before.some(item => item.repeat && !item.done &&
        sourceBoard(scope).tasks.some(next => next.id === item.id && next.dueBy !== item.dueBy));
      undoMessage.textContent = repeated && undo.message === "Task completed." ? "Next occurrence scheduled." : undo.message;
      undoBar.hidden = false;
      undoTimer = setTimeout(dismissUndo, 10000);
    }
    render();
    if (keyboardAction && undo && document.activeElement === document.body) undoButton.focus({preventScroll:true});
    if (focusId != null) {
      const target = list.querySelector(`li[data-id="${focusId}"] ${selector}`);
      if (target && !target.disabled && !target.closest("[hidden]")) target.focus();
      else if (target?.disabled) target.closest(".task-order")?.querySelector("button:not(:disabled)")?.focus();
    }
    return true;
  } catch (error) {
    showFailure(error);
    return false;
  } finally {
    saving = false;
    // Allow the caller to finish updating the dialog or the pending row first.
    if (pendingChecks.size || queuedTab) setTimeout(flushActions, 0);
  }
}

add.onclick = () => {
  if (scheduleVisible()) return openBlock();
  if (currentList==="day" && dayPerson) return openTaskDialog({scope:"family"});
  openTaskDialog();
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
    if (hasDraft() || saving || undoEntry) updateNotice.hidden = false;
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

function dueControl(host, task, members, chore) {
  const panel = document.createElement("div");
  const label = document.createElement("label");
  const input = document.createElement("input");
  const clear = document.createElement("button");
  panel.className = "due-panel";
  input.type = "date";
  input.min = "0001-01-01";
  input.max = "9999-12-31";
  input.value = task.dueBy || "";
  if (chore) {
    input.type = "hidden";
    panel.append(input);
  } else {
    label.append("Due by", input);
    clear.type = "button";
    clear.title = "Clear due date";
    clear.setAttribute("aria-label", clear.title);
    clear.textContent = "×";
    clear.className = "clear-field";
    const dateRow = document.createElement("div");
    dateRow.className = "clearable";
    dateRow.append(label, clear);
    panel.append(dateRow);
  }
  const fields = document.createElement("div");
  fields.className = "schedule-fields";
  panel.append(fields);
  let assignee = task.assignee || "";
  const removeTime = document.createElement("button");
  removeTime.type = "button";
  removeTime.className = "clear-field";
  removeTime.title = "Clear reminder";
  removeTime.setAttribute("aria-label", removeTime.title);
  removeTime.textContent = "×";
  removeTime.onclick = () => {
    remind.value = "";
    early.selectedIndex = 0;
    update();
  };
  const assignment = document.createElement("div");
  assignment.className = "assignment-row";
  const choices = document.createElement("div");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "Assign to");
  assignment.append("Assign to", choices);
  choices.className = "member-choices";
  const rotate = document.createElement("button");
  rotate.type = "button";
  rotate.className = "rotate-choice quiet-button";
  rotate.textContent = "Rotate";
  const modes = document.createElement("div");
  modes.className = "assignment-modes";
  modes.setAttribute("role","group");
  modes.setAttribute("aria-label","Assignment");
  modes.append(rotate);
  let turns = task.rotation ? [...task.rotation] : null;
  rotate.onclick = ()=>{
    turns = turns ? null : assignee ? [assignee] : [];
    markChoice();
  };
  function markChoice() {
    modes.hidden = members.length<2 || !repeat.value;
    const rotating = Boolean(turns && (chore || !modes.hidden));
    rotate.setAttribute("aria-pressed",String(rotating));
    for (const choice of choices.children) {
      const index = rotating ? turns.indexOf(choice.value) : -1;
      choice.setAttribute("aria-pressed",String(rotating ? index>=0 : choice.value===assignee));
      if (index>=0 && turns.length>1) {
        const turn = (index-turns.indexOf(assignee)+turns.length)%turns.length+1;
        choice.dataset.turn = turn;
        choice.setAttribute("aria-description","Turn "+turn);
      } else {
        delete choice.dataset.turn;
        choice.removeAttribute("aria-description");
      }
    }
  }
  fields.innerHTML = `
    <label class="repeat-line">Repeat <select aria-label="Repeat">
      <option value="">Never</option><option value="day">Daily</option>
      <option value="week">Weekly</option><option value="month">Monthly</option>
      <option value="year">Yearly</option></select></label>
    <label hidden class="interval">Every <input type="number" min="1" max="365" value="1" aria-label="Repeat interval"><span></span></label>
    <div class="clearable"><label>Reminder <input type="time" aria-label="Reminder time"></label></div>
    <label hidden>When <select aria-label="Reminder day"><option>On due date</option><option>Day before</option></select></label>`;
  const [repeat, every, remind, early] = fields.querySelectorAll("input,select");
  remind.closest(".clearable").append(removeTime);
  if (!chore) fields.append(modes);
  fields.append(assignment);
  const picker = document.createElement("div");
  picker.className = "schedule-days";
  picker.setAttribute("role","group");
  every.parentElement.after(picker);
  const days = {weekdays:[], monthdays:[]};
  const originalMode = task.scheduleDays ? task.repeat+"days" : task.repeat;
  if (task.scheduleDays) days[originalMode] = [...task.scheduleDays];
  if (chore || task.scheduleDays) {
    repeat.add(new Option("Days of week","weekdays"));
    repeat.add(new Option("Days of month","monthdays"));
  }
  if (chore) {
    repeat.parentElement.firstChild.textContent = "Schedule ";
    repeat.setAttribute("aria-label","Schedule");
    if (task.id && !task.repeat) repeat.options[0].textContent = "Once";
    else repeat.options[0].remove();
    if (task.repeat!=="year") repeat.querySelector('[value="year"]').remove();
  }
  repeat.value = originalMode || (chore && !task.id ? "day" : "");
  function showDays() {
    const mode = repeat.value;
    const weekly = mode==="weekdays";
    picker.hidden = !days[mode];
    if (picker.hidden) return;
    if (picker.dataset.mode===mode) {
      for (const button of picker.children)
        button.setAttribute("aria-pressed",String(days[mode].includes(Number(button.value))));
      return;
    }
    picker.dataset.mode = mode;
    picker.setAttribute("aria-label",weekly ? "Days of week" : "Days of month");
    picker.replaceChildren();
    for (let day=1; day<=(weekly ? 7 : 31); day++) {
      const button = document.createElement("button");
      button.type = "button";
      button.value = day;
      button.textContent = weekly ? weekdayLabels[day-1] : day;
      if (weekly) button.setAttribute("aria-label",weekNames[day-1]);
      button.setAttribute("aria-pressed",String(days[mode].includes(day)));
      button.onclick = ()=>{
        const values = days[mode];
        if (values.includes(day)) values.splice(values.indexOf(day),1);
        else values.push(day);
        values.sort((a,b)=>a-b);
        button.setAttribute("aria-pressed",String(values.includes(day)));
      };
      picker.append(button);
    }
  }
  every.value = task.every || 1;
  remind.value = task.remind || "";
  early.selectedIndex = task.early ? 1 : 0;
  input.onchange = remind.oninput = update;
  every.oninput = update;
  repeat.onchange = ()=>{
    if (chore) input.value = task.dueBy || "";
    update();
  };
  update();

  if (!members.some(person => person.id === assignee)) assignee = "";
  for (const person of members) {
    const choice = document.createElement("button");
    choice.type = "button";
    choice.title = "Assign to " + memberName(person);
    choice.setAttribute("aria-label", choice.title + ", colour " + person.colour);
    choice.value = person.id;
    choice.append(memberIcon(person));
    choice.onclick = () => {
      if (chore && assignee && assignee!==person.id && !turns) turns = [assignee];
      if (turns && (chore || !modes.hidden)) {
        // Keep the visible first turn at the front when editing a rotation.
        const first = turns.indexOf(assignee);
        if (first>0) turns = turns.slice(first).concat(turns.slice(0,first));
        if (turns.includes(person.id)) turns = turns.filter(id=>id!==person.id);
        else turns.push(person.id);
        if (!turns.includes(assignee)) assignee = turns[0] || "";
        if (chore && turns.length<2) turns = null;
        if (chore && turns && !repeat.value) {
          repeat.value = "day";
          update();
        }
      } else assignee = assignee === person.id ? "" : person.id;
      markChoice();
    };
    choices.append(choice);
  }
  assignment.hidden = !members.length;
  markChoice();
  function update() {
    if (chore && !repeat.value && turns) repeat.value = "day";
    if (!repeat.value) turns = null;
    showDays();
    const interval = Boolean(repeat.value && picker.hidden);
    every.parentElement.hidden = !interval;
    every.required = interval;
    every.disabled = !interval;
    every.nextElementSibling.textContent = repeat.value + (Number(every.value) === 1 ? "" : "s");
    removeTime.hidden = early.parentElement.hidden = !remind.value;
    input.required = Boolean(repeat.value || remind.value);
    markChoice();
  }
  input.quickControls = { repeat, every, remind };
  input.setAssignee = value => { assignee = value; markChoice(); };
  input.refresh = weekday => {
    if (weekday) days.weekdays = [weekday];
    clear.hidden = !input.value;
    if (!remind.value) early.selectedIndex = 0;
    update();
  };
  input.details = () => {
    const scheduleDays = days[repeat.value];
    const unit = scheduleDays ? (repeat.value==="weekdays" ? "week" : "month") : repeat.value;
    if (scheduleDays?.length) {
      const unchanged = originalMode===repeat.value && sameField(scheduleDays,task.scheduleDays);
      input.value = unchanged ? task.dueBy : matchingDay(unit,scheduleDays,dayKey(new Date()));
    } else if (chore && !input.value && (unit || remind.value)) input.value = dayKey(new Date());
    return {
      scheduleDays, repeat: unit || undefined, every: scheduleDays ? 1 : unit ? Number(every.value) : undefined,
      anchor: repeat.value ? (task.dueBy === input.value && task.anchor || Number(input.value.slice(-2))) : undefined,
      remind: remind.value || undefined, early: remind.value && early.selectedIndex === 1 || undefined,
      assignee: assignee || undefined,
      rotation: (chore || !modes.hidden) && turns || undefined
    };
  };
  host.append(panel);
  input.oninput = () => { clear.hidden = !input.value; };
  clear.onclick = () => {
    input.value = "";
    repeat.value = remind.value = "";
    update();
    input.blur();
    input.oninput();
  };
  input.oninput();
  return input;
}

function describeDue(badge, task, omitDate = false) {
  const today = dayKey(new Date());
  const date = asDay(task.dueBy);
  const overdue = !task.done && task.dueBy < today;
  const year = task.dueBy.slice(0, 4);
  const text = task.dueBy === today ? "today" :
    shortDay.format(date) + (year === today.slice(0, 4) ? "" : " " + year);
  const progress = badge.querySelector(".task-progress");
  const details = omitDate ? [] : [(overdue ? "Overdue · " : "Due ") + text];
  if (task.scheduleDays) {
    details.push("↻ "+scheduleLabel(task));
  } else if (task.repeat) {
    const frequency = { day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" };
    details.push("↻ " + (task.every === 1 ? frequency[task.repeat] : "Every " + task.every + " " + task.repeat + "s"));
  }
  if (task.rotation) {
    const next = task.rotation[(task.rotation.indexOf(task.assignee)+1)%task.rotation.length];
    const person = members.find(p=>p.id===next);
    if (person) details.push("Next "+(person.name || person.letter));
  }
  if (task.remind) details.push(task.remind + (task.early ? " day before" : ""));
  badge.textContent = details.join(" · ");
  if (progress) badge.append(progress);
  badge.classList.toggle("late", overdue);
}

function fillTaskTitle(button,task) {
  button.textContent = task.title;
  if (!task.notes) return;
  const preview = document.createElement("span");
  preview.className = "note-preview";
  preview.textContent = task.notes;
  button.append(preview);
}

const reschedule = document.getElementById("reschedule");
function rescheduleButton(task,scope) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "reschedule-task quiet-button";
  button.title = "Reschedule";
  button.setAttribute("aria-label","Reschedule "+task.title);
  button.setAttribute("aria-haspopup","dialog");
  button.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M9 15h6m-2.5-2.5L15 15l-2.5 2.5"/></svg>';
  button.onclick = ()=>openReschedule(task,scope);
  return button;
}

function openReschedule(task,scope) {
  if (saving || loading) return;
  closeOpenRow?.();
  const form = reschedule.querySelector("form");
  const date = form.querySelector("input");
  const error = form.querySelector("[role=alert]");
  const presets = document.getElementById("date-presets");
  const today = dayKey(new Date());
  const day = weekday(today);
  document.getElementById("reschedule-name").textContent = task.title;
  reschedule.querySelector("header button").onclick = ()=>reschedule.close();
  reschedule.oncancel = event=>{ if (saving) event.preventDefault(); };
  date.value = task.dueBy || today;
  error.textContent = "";
  presets.replaceChildren();
  const choices = [["Tomorrow",1],["Weekend",day<5 ? 5-day : 12-day],["Next week",7-day]];
  for (const [label,offset] of choices) {
    const target = shiftDate(today,offset);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    const hint = document.createElement("small");
    hint.textContent = shortDay.format(asDay(target));
    button.append(hint);
    button.onclick = ()=>apply(target);
    presets.append(button);
  }
  async function apply(target) {
    if (saving || loading || !validDate(target)) return;
    if (target===task.dueBy) return reschedule.close();
    reschedule.inert = true;
    const ok = await save(tasks=>{
      const item = tasks.find(t=>t.id===task.id);
      requireUnchanged(item && !item.done && item.dueBy===task.dueBy && item.repeat===task.repeat && sameField(item.scheduleDays,task.scheduleDays));
      item.dueBy = target;
      if (item.repeat) item.anchor = Number(target.slice(-2));
    },null,undefined,{message:"Rescheduled to "+shortDay.format(asDay(target))+"."},scope);
    reschedule.inert = false;
    if (ok) reschedule.close();
    else error.textContent = notice.textContent || "Couldn’t reschedule.";
  }
  form.onsubmit = event=>{event.preventDefault(); apply(date.value);};
  reschedule.showModal();
}

function labelTaskButton(button,task) {
  const due = button.querySelector("time")?.textContent;
  button.setAttribute("aria-label", (task.done ? "Completed. " : "") +
    "Edit " + task.title + (due ? ", " + due : ""));
}

const calendar = document.querySelector("#calendar");
const viewToggle = document.querySelector("#view-toggle");
const agenda = document.querySelector("#agenda");
const days = document.querySelector("#days");
let selectedDay = dayKey(new Date());

function showCalendar(open, mode = false) {
  closeFilters();
  setScheduleMode(open && currentList !== "day" && mode);
  closeOpenRow?.();
  calendar.hidden = !open;
  configureFilters();
  searchToggle.hidden = open;
  document.querySelector("#list-view").hidden = open;
  viewToggle.title = open ? "Show list" : "Show calendar";
  viewToggle.setAttribute("aria-label", viewToggle.title);
  viewToggle.setAttribute("aria-expanded", String(open));
  if (open) {
    closeBlockList();
    renderCalendar();
  } else {
    resetGoogle();
    agenda.replaceChildren();
    if (board) filterTasks();
  }
}

function resetCalendar() {
  selectedDay = dayKey(new Date());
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

function renderCalendar() {
  updateTodayIcons();
  if (scheduleVisible()) return renderSchedule();
  const today = dayKey(new Date());
  const date = asDay(selectedDay);
  const month = selectedDay.slice(0, 7);
  const following = asDay(month+"-01");
  following.setMonth(following.getMonth()+1);
  googleRange(month+"-01",dayKey(following));
  const scheduled = new Map();
  for (const task of board.tasks) {
    if (!matchesFilters(task)) continue;
    if (!task.dueBy?.startsWith(month) || pausedChore(board,task,task.dueBy)) continue;
    if (!scheduled.has(task.dueBy)) scheduled.set(task.dueBy, []);
    scheduled.get(task.dueBy).push(task);
  }
  document.querySelector("#month-label").textContent = monthName.format(date);
  document.querySelector("#day-label").textContent = fullDay.format(date);
  document.querySelector("#previous-month").disabled = month === "0001-01";
  document.querySelector("#next-month").disabled = month === "9999-12";
  const focusedDate = days.contains(document.activeElement) ? document.activeElement.dataset.date : null;
  days.replaceChildren();
  date.setDate(1);
  while (dayKey(date).startsWith(month)) {
    const key = dayKey(date);
    const entries = scheduled.get(key) || [];
    const blocks = blocksOn(key);
    const external = googleOn(key).length;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.date = key;
    button.textContent = date.getDate();
    button.setAttribute("aria-pressed", String(key === selectedDay));
    if (key === today) button.setAttribute("aria-current", "date");
    if (date.getDate() === 1) button.style.gridColumnStart = (date.getDay() + 6) % 7 + 1;
    const pending = entries.filter(task => !task.done).length;
    button.setAttribute("aria-label", fullDay.format(date) + ", " + pending + " open, " +
      (entries.length - pending) + " completed, " + blocks.length + " time blocks, " + external + " Google events");
    if (entries.length || blocks.length || external) {
      const count = document.createElement("span");
      count.textContent = pending + blocks.length + external || "✓";
      count.className = pending && key < today ? "late" : "";
      button.append(count);
      const colours = new Set([...blocks, ...googleOn(key)].map(eventColour));
      if (colours.size) {
        const markers = document.createElement("div");
        markers.className = "month-colours";
        markers.setAttribute("aria-hidden","true");
        for (const colour of [...colours].slice(0,4)) {
          const mark = document.createElement("i");
          mark.style.backgroundColor = colour;
          markers.append(mark);
        }
        button.append(markers);
      }
    }
    button.onclick = () => {
      selectDay(key);
      days.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    };
    days.append(button);
    date.setDate(date.getDate() + 1);
  }

  if (focusedDate) days.querySelector('[data-date="'+focusedDate+'"]')?.focus({preventScroll:true});

  // Divide a consistent height between four, five or six actual weeks.
  days.style.setProperty("--weeks", Math.ceil(((asDay(month + "-01").getDay() + 6) % 7 + days.childElementCount) / 7));
  const items = scheduled.get(selectedDay) || [];
  const byTask = new Map(board.tasks.map(task => [task.id, task]));
  const categories = new Map(board.categories.map(category => [category.id, category.name]));
  agenda.replaceChildren();
  // Merge both calendars before sorting so earlier events always appear first.
  const events = [
    ...blocksOn(selectedDay).map(block=>({item:block,external:false})),
    ...googleOn(selectedDay).map(event=>({item:event,external:true}))
  ];
  events.sort((a,b)=>Number(!!b.item.allDay)-Number(!!a.item.allDay) || a.item.from-b.item.from);
  for (const {item,external} of events) {
    const row = document.createElement("li");
    const button = external ? googleRow(item) : blockRow(item,false);
    if (external) {
      button.className = "block-row";
      const meta = document.createElement("small");
      meta.textContent = [item.allDay ? "All day" : item.timeLabel, item.location].filter(Boolean).join(" · ");
      button.append(meta);
    }
    row.append(button);
    agenda.append(row);
  }
  document.querySelector("#day-empty").hidden = items.length + events.length > 0;
  for (const task of items.sort(displayOrder)) {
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
    bindCompletion(check, task, currentList);
    const title = document.createElement("button");
    title.className = "task-title";
    fillTaskTitle(title,task);
    const path = document.createElement("small");
    path.textContent = [categories.get(root.categoryId) || "Uncategorized",
      ...parents.map(parent => parent.title)].join(" › ");
    title.append(path);
    title.setAttribute("aria-haspopup", "dialog");
    title.onclick = () => openTaskDialog({ task });
    row.append(check, title);
    appendPriority(row, task);
    appendMember(row, task);
    if (!task.done) row.append(rescheduleButton(task,currentList));
    agenda.append(row);
  }
}

let lastToday = dayKey(new Date());
function refreshDates() {
  const today = dayKey(new Date());
  if (!board || lastToday === today) return;
  lastToday = today;
  if (currentList === "day" || dueFilter.value) return render();
  const tasks = new Map(board.tasks.map(task => [task.id, task]));
  for (const badge of list.querySelectorAll(".due-label")) {
    const task = tasks.get(Number(badge.closest("li").dataset.id));
    describeDue(badge, task);
    labelTaskButton(badge.parentElement,task);
  }
  if (!calendar.hidden) renderCalendar();
}
document.addEventListener("visibilitychange", refreshDates);
setInterval(refreshDates, 60000);

const weekNames = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];

function scheduleLabel(task) {
  const days = task.scheduleDays;
  return task.repeat==="week" ? days.map(day=>weekNames[day-1].slice(0,3)).join(", ") :
    "Monthly · "+days.join(", ");
}

// ISO weekdays start on Monday. A missing month date skips that month.
function matchingDay(unit,days,first) {
  const date = asDay(first);
  for (let i=0;i<62;i++) {
    const day = unit==="week" ? (date.getDay() || 7) : date.getDate();
    if (days.includes(day) && validDate(dayKey(date))) return dayKey(date);
    date.setDate(date.getDate()+1);
  }
  throw Error("The next occurrence is outside the supported date range.");
}

// Advance on a calendar boundary, preserving the original day after short months.
function nextOccurrence(task, today = dayKey(new Date())) {
  if (task.scheduleDays) {
    return matchingDay(task.repeat,task.scheduleDays,shiftDate(today>task.dueBy ? today : task.dueBy,1));
  }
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

function advanceTask(tasks, item, scope, today = dayKey(new Date())) {
  const chore = scope==="family" && sourceBoard(scope).categories.some(c=>c.id===item.categoryId && isChores(c));
  // Late interval chores start a fresh interval. Fixed dates and ordinary
  // task repeats keep their calendar alignment.
  let base = item;
  if (chore && !item.scheduleDays && item.repeat!=="year" && today>item.dueBy) {
    item.anchor = Number(today.slice(-2));
    base = {...item,dueBy:today};
  }
  const next = nextOccurrence(base,today);
  const shift = Math.round((asDay(next) - asDay(item.dueBy)) / 86400000);
  item.dueBy = next;
  if (item.rotation) {
    const turn = item.rotation.indexOf(item.assignee);
    item.assignee = item.rotation[(turn+1)%item.rotation.length];
  }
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
  if (person.name) return person.name;
  return person.letter + (person.id === userId ? " · You" : person.email ? " · " + person.email : "");
}

// Pick whichever foreground gives the higher contrast on the actual swatch.
function initialInk(colour) {
  const [r,g,b] = colour.slice(1).match(/../g).map(hex=>{
    const channel = parseInt(hex,16)/255;
    return channel <= .04045 ? channel/12.92 : ((channel+.055)/1.055)**2.4;
  });
  const luminance = .2126*r + .7152*g + .0722*b;
  return (luminance+.05)/.05 > 1.05/(luminance+.05) ? "black" : "white";
}

function memberIcon(person) {
  const icon = document.createElement("span");
  icon.className = "member-icon";
  icon.textContent = person.letter;
  icon.style.backgroundColor = person.colour;
  icon.style.color = initialInk(person.colour);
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


function displayOrder(a, b) {
  const done = Number(a.done) - Number(b.done);
  if (done) return done;
  let order = 0;
  if (sortOrder.value === "priority") order = priorities.indexOf(b.priority) - priorities.indexOf(a.priority);
  if (sortOrder.value === "name") order = a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });
  if (sortOrder.value === "due" || (!sortOrder.value && currentList === "day")) {
    order = a.dueBy && b.dueBy ? a.dueBy.localeCompare(b.dueBy) : Number(!a.dueBy) - Number(!b.dueBy);
  }
  return order || compareTasks(a, b);
}

function appendPriority(container, task) {
  if (!task.priority) return;
  const flag = document.createElement("span");
  flag.className = "priority";
  flag.dataset.level = task.priority;
  flag.title = task.priority + " priority";
  flag.setAttribute("role", "img");
  flag.setAttribute("aria-label", flag.title);
  flag.textContent = ["↓", "=", "↑", "!!"][priorities.indexOf(task.priority)];
  container.append(flag);
}

function filtering() {
  return Boolean(mine.checked || priorityFilter.value || dueFilter.value || sourceFilter.value);
}

function matchesFilters(task, scope = currentList) {
  if (mine.checked && task.assignee !== userId) return false;
  if (sourceFilter.value && sourceFilter.value !== scope) return false;
  if (priorityFilter.value && (task.priority || "none") !== priorityFilter.value) return false;
  if (!dueFilter.value) return true;
  if (dueFilter.value === "none") return !task.dueBy;
  if (!task.dueBy) return false;
  const date = new Date();
  const today = dayKey(date);
  if (dueFilter.value === "today") return task.dueBy === today;
  if (dueFilter.value === "late") return task.dueBy < today && task.done !== true && task.done !== "1";
  date.setDate(date.getDate() + 6);
  return task.dueBy >= today && task.dueBy <= dayKey(date);
}

function configureFilters() {
  const day = currentList === "day";
  const timed = scheduleVisible();
  sortOrder.closest("label").hidden = timed;
  const filterLabel = timed ? "Task filters" : "Sort & filter";
  filters.querySelector("strong").textContent = filterLabel;
  filters.setAttribute("aria-label",filterLabel);
  filterToggle.title = filterLabel;
  filterToggle.setAttribute("aria-label",filterLabel);
  document.querySelector("#mine-row").hidden = currentList !== "family";
  document.querySelector("#source-row").hidden = !day || Boolean(dayPerson);
  sortOrder.options[0].textContent = day ? "Due date" : "Manual order";
  sortOrder.querySelector('[value="due"]').hidden = day;
  completedToggle.disabled = !calendar.hidden;
  filterToggle.classList.toggle("active", filtering() || (!timed && Boolean(sortOrder.value)) || (showCompleted && calendar.hidden));
}

function closeFilters() {
  filters.hidden = true;
  filterToggle.setAttribute("aria-expanded", "false");
}
function resetFilters() {
  showCompleted = false;
  filters.reset();
  closeFilters();
  filterToggle.classList.remove("active");
}
function applyFilters() {
  configureFilters();
  searchFolds.clear();
  searchCategories.clear();
  render();
}
filterToggle.onclick = () => {
  if (!filters.hidden) return closeFilters();
  closeOpenRow?.();
  filters.hidden = false;
  filterToggle.setAttribute("aria-expanded", "true");
  filters.scrollTop = 0;
};
filters.onchange = applyFilters;
filters.onsubmit = event => {
  event.preventDefault();
  closeFilters();
  filterToggle.focus();
};
document.querySelector("#filter-reset").onclick = () => {
  showCompleted = false;
  filters.reset();
  applyFilters();
};
function dismissOutsideFilters(event) {
  if (!filters.hidden && !filters.contains(event.target) && !filterToggle.contains(event.target)) closeFilters();
}
document.addEventListener("pointerdown", dismissOutsideFilters);
document.addEventListener("focusin", dismissOutsideFilters);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !filters.hidden) {
    closeFilters();
    filterToggle.focus();
  }
});

// Only opaque task references are stored on the signed-in user's private board.
function pickKey(scope, task) {
  return (scope === "family" ? dayFamily.id : "personal") + "/" + task.id +
    (task.repeat ? "/" + task.dueBy : "");
}

function setPick(next, key, include) {
  const date = dayKey(new Date());
  const picks = new Set(next.myDay?.date === date ? next.myDay.picks : []);
  if (include) picks.add(key);
  else picks.delete(key);
  next.myDay = { date, picks: [...picks] };
}

planButton.onclick = () => {
  planning = !planning;
  search.value = "";
  renderDay();
};

// For Me uses the calendar's Monday-based weeks and exclusive end dates.
function forMePeriods(today) {
  const tomorrow = shiftDate(today,1);
  const after = shiftDate(today,2);
  const monday = shiftDate(today,7-weekday(today));
  return [
    {id:"today",label:"Today",first:today,until:tomorrow},
    {id:"tomorrow",label:"Tomorrow",first:tomorrow,until:after},
    {id:"week",label:"Rest of week",first:after,until:monday},
    {id:"next",label:"Next week",first:after>monday ? after : monday,until:shiftDate(monday,7)}
  ];
}

let dayPerson = "";
function renderDayPeople() {
  const people = document.querySelector("#day-people");
  const profiles = members.filter(p=>p.profile);
  if (!profiles.some(p=>p.id===dayPerson)) dayPerson = "";
  planButton.hidden = Boolean(dayPerson);
  add.title = dayPerson ? "New family task" : "New personal task";
  add.setAttribute("aria-label",add.title);
  document.querySelector("#source-row").hidden = Boolean(dayPerson);
  people.hidden = !profiles.length;
  people.replaceChildren();
  if (!profiles.length) return;
  for (const profile of [null,...profiles]) {
    const id = profile?.id || "";
    const button = actionButton(profile?.name || "Me",()=>{
      if (dayPerson===id || loading || saving) return;
      dayPerson = id;
      planning = false;
      sourceFilter.value = "";
      configureFilters();
      renderDay();
    });
    if (profile) button.prepend(memberIcon(profile));
    button.setAttribute("aria-pressed",String(id===dayPerson));
    people.append(button);
  }
}

const forMeOpen = new Set(["today"]);
const forMeCalendars = new Map();
let forMeDate;
function resetForMe(resetFolds = true) {
  for (const state of forMeCalendars.values()) state.controller.abort();
  forMeCalendars.clear();
  if (resetFolds) {
    forMeOpen.clear();
    forMeOpen.add("today");
  }
}

function refreshForMe(force = false) {
  if (currentList!=="day" || !board || planning || settingsOpen) return;
  if (force) resetForMe(false);
  if (force) return renderDay();
  for (const state of forMeCalendars.values()) {
    if (state.expires<=Date.now()) state.refresh();
  }
}

function loadForMeEvents(period,scope,paint,refresh) {
  const family = scope==="family" ? dayFamily.id : null;
  const key = [period.first,period.until,family,Intl.DateTimeFormat().resolvedOptions().timeZone].join("/");
  let state = forMeCalendars.get(key);
  if (!state || state.expires<=Date.now()) {
    const controller = new AbortController();
    state = {controller,days:state?.days,expires:Infinity};
    forMeCalendars.set(key,state);
    const midnight = key=>new Date(key+"T00:00:00").toISOString();
    googleRequest("events",{family,start:midnight(period.first),end:midnight(period.until)},controller.signal)
      .then(result=>{
        state.days = googleSegments(result.events || [],period.first,period.until);
        state.error = result.partial;
      }).catch(()=>{ state.error = true; }).finally(()=>{
        if (forMeCalendars.get(key)!==state) return;
        state.expires = Date.now()+120000;
        state.paint();
      });
  }
  state.paint = paint;
  state.refresh = refresh;
  return state;
}

function forMeEvent(scope,date,event,external,showDate) {
  const title = external ? event.title : blockName(event,sourceBoard(scope));
  const when = event.allDay ? "All day" : event.timeLabel || clockTime(event.from)+"–"+clockTime(event.to);
  const source = scope==="family" ? "Family" : "Personal";
  const label = [showDate && shortDay.format(asDay(date)),when,source].filter(Boolean).join(" · ");
  const row = document.createElement("li");
  row.className = "for-event";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "block-row";
  button.style.borderColor = eventColour(event);
  button.textContent = title;
  const detail = document.createElement("small");
  detail.textContent = label;
  button.append(detail);
  button.onclick = external ? ()=>googleDetail(event,scope==="family" ? dayFamily.id : null) :
    ()=>openBlock(event.original,event.occurrence,540,"",scope);
  row.append(button);
  return row;
}

function forMeTask(entry) {
  const {scope,task,sourceLabel,key,picked,automatic} = entry;
  const row = document.createElement("div");
  row.className = "task-content";

  const title = document.createElement("button");
  title.className = "task-title";
  fillTaskTitle(title,task);
  title.setAttribute("aria-haspopup", "dialog");
  title.onclick = () => openTaskDialog({ task, scope });
  const meta = document.createElement("span");
  meta.className = "day-task-details";
  if (!task.parentId) {
    const origin = document.createElement("small");
    origin.textContent = sourceLabel;
    meta.append(origin);
  }
  if (task.dueBy) {
    const badge = document.createElement("time");
    badge.className = "due-label";
    badge.dateTime = task.dueBy;
    meta.append(badge);
    describeDue(badge, task, entry.dateInHeading);
    if (!badge.textContent) badge.remove();
  }
  if (meta.childElementCount) title.append(meta);
  const action = document.createElement("button");
  if (planning) {
    action.className = "day-pick quiet-button";
    action.disabled = Boolean(automatic);
    action.textContent = automatic || picked ? "✓" : "+";
    action.setAttribute("aria-pressed", String(Boolean(automatic || picked)));
    action.setAttribute("aria-label", (automatic ? "Due automatically: " : picked ? "Remove from Today: " : "Add to Today: ") + task.title);
    action.onclick = () => save((tasks, categories, changed, next) => setPick(next, key, !picked));
  } else {
    action.className = "task-check";
    action.setAttribute("aria-label", "Complete " + task.title);
    bindCompletion(action, task, scope);
  }
  row.append(action, title);
  appendPriority(row, task);
  if (scope === "family") appendMember(row, task);
  if (!planning) row.append(rescheduleButton(task,scope));
  return row;
}

// Build a separate tree for each displayed day. Task objects belong to one
// board, so equal numeric IDs from Personal and Family never share a branch.
function forMeTrees(entries) {
  const dates = new Map();
  for (const entry of entries) {
    const date = entry.date;
    if (!dates.has(date)) dates.set(date,new Map());
    let siblings = dates.get(date);
    for (const task of [...entry.parents,entry.task]) {
      if (!siblings.has(task)) siblings.set(task,{task,sourceLabel:entry.sourceLabel,children:new Map()});
      const node = siblings.get(task);
      if (task===entry.task) node.entry = entry;
      siblings = node.children;
    }
  }

  function branch({task,sourceLabel,entry,children}) {
    const row = document.createElement("li");
    if (entry) {
      row.dataset.scope = entry.scope;
      row.dataset.id = task.id;
      row.append(forMeTask(entry));
    } else {
      const context = document.createElement("div");
      context.className = "for-parent";
      context.textContent = task.title;
      if (!task.parentId) {
        const origin = document.createElement("small");
        origin.textContent = sourceLabel;
        context.append(origin);
      }
      row.append(context);
    }
    if (children.size) {
      const nested = document.createElement("ul");
      nested.className = "for-children";
      nested.setAttribute("aria-label","Subtasks of "+task.title);
      for (const child of children.values()) nested.append(branch(child));
      row.append(nested);
    }
    return row;
  }

  const roots = [];
  for (const [date,trees] of dates) {
    for (const tree of trees.values()) roots.push({date,minute:-2,row:branch(tree)});
  }
  return roots;
}

function updateForMeCount() {
  document.getElementById("result-count").textContent = String(list.querySelectorAll("li[data-id], .for-event").length);
}

function forMeSection(period,entries,query) {
  const {id,label,first,until} = period;
  const section = document.createElement("section");
  section.className = "for-me";
  section.id = "for-"+id;
  section.innerHTML = '<div class="category-heading"><h2><button class="category-fold" type="button"></button></h2></div><div hidden><ul></ul><small class="for-note"></small></div>';
  const fold = section.querySelector("button");
  const panel = section.lastElementChild;
  panel.id = section.id+"-items";
  fold.setAttribute("aria-controls",panel.id);
  fold.textContent = label;
  const line = document.createElement("span");
  line.className = "category-rule";
  fold.append(line);
  if (first<until) {
    const dates = document.createElement("small");
    const last = shiftDate(until,-1);
    dates.textContent = shortDay.format(asDay(first))+(first===last ? "" : " – "+shortDay.format(asDay(last)));
    fold.append(dates);
  }
  const rows = panel.querySelector("ul");
  const note = panel.querySelector(".for-note");
  const states = new Map();
  // Local occurrences stay fixed for this render. Google segments are replaced on refresh.
  const localDays = new Map();
  const eventRows = new WeakMap();
  function paint() {
    const items = [...entries];
    let pending = false, failed = false;
    for (const [scope,state] of states) {
      pending ||= !state.days && !state.error;
      failed ||= state.error;
      for (let date=first;date<until;date=shiftDate(date,1)) {
        if (!matchesFilters({dueBy:date},scope) || priorityFilter.value) continue;
        const append = (event,external)=>{
          if (dayPerson && eventAssignee(event,dayFamily.board)!==dayPerson) return;
          const title = external ? event.title : blockName(event,sourceBoard(scope));
          const text = normalize([title,event.location,scope].join(" "));
          if (!query.split(/\s+/).every(word=>text.includes(word))) return;
          if (!eventRows.has(event)) eventRows.set(event,forMeEvent(scope,date,event,external,id==="week" || id==="next"));
          const row = eventRows.get(event);
          items.push({date,minute:event.allDay ? -1 : event.from,row});
        };
        const key = scope+"/"+date;
        if (!localDays.has(key)) localDays.set(key,blocksOn(date,sourceBoard(scope)));
        for (const block of localDays.get(key)) append(block,false);
        for (const event of state.days?.get(date) || []) append(event,true);
      }
    }
    items.sort((a,b)=>a.date.localeCompare(b.date) || a.minute-b.minute);
    // Keep focused buttons connected while the other calendar is loading.
    const visible = new Set(items.map(item=>item.row));
    for (const old of rows.querySelectorAll(".for-event")) if (!visible.has(old)) old.remove();
    let cursor = rows.firstChild;
    for (const {row} of items) {
      if (row===cursor) cursor = cursor.nextSibling;
      else rows.insertBefore(row,cursor);
    }
    note.textContent = failed ? "Some calendar entries couldn’t load." : items.length ? "" :
      pending ? "Loading calendar…" : query || filtering() ? "No matches" : "Nothing planned";
    note.hidden = !note.textContent;
    if (query && section.isConnected) updateForMeCount();
  }
  function show(open,animate) {
    if (open) {
      if (first<until && !priorityFilter.value && !["none","late"].includes(dueFilter.value)) {
        for (const scope of ["personal","family"]) {
          if ((scope==="family" && !dayFamily) || (dayPerson && scope==="personal") ||
              (sourceFilter.value && sourceFilter.value!==scope)) continue;
          const visible = ()=>section.isConnected && fold.getAttribute("aria-expanded")==="true";
          states.set(scope,loadForMeEvents(period,scope,
            ()=>{ if (visible()) paint(); },
            ()=>{ if (visible()) show(true,false); }));
        }
      }
      paint();
    }
    setPanel(panel,fold,open,animate);
  }
  fold.onclick = ()=>{
    const open = fold.getAttribute("aria-expanded")!=="true";
    if (!query) open ? forMeOpen.add(id) : forMeOpen.delete(id);
    show(open,true);
  };
  show(Boolean(query) || forMeOpen.has(id),false);
  return section;
}

function renderDay() {
  const today = dayKey(new Date());
  if (forMeDate!==today) {
    forMeDate = today;
    resetForMe();
  }
  renderDayPeople();
  const periods = forMePeriods(today);
  const picks = new Set(board.myDay?.date === today ? board.myDay.picks : []);
  const query = normalize(search.value.trim());
  const entries = [];
  let total = 0;
  for (const scope of ["personal", "family"]) {
    if ((scope === "family" && !dayFamily) || (scope==="personal" && dayPerson)) continue;
    const source = sourceBoard(scope);
    const tasks = new Map(source.tasks.map(task => [task.id, task]));
    const categories = new Map(source.categories.map(category => [category.id, category.name]));
    for (const task of source.tasks) {
      if (task.done) continue;
      const key = pickKey(scope, task);
      const mine = scope==="personal" || task.assignee===(dayPerson || userId);
      const automatic = mine && (task.dueBy ? task.dueBy<=today : Boolean(dayPerson));
      const picked = !dayPerson && picks.has(key);
      if (pausedChore(source,task,planning || automatic || picked ? today : task.dueBy)) continue;
      if (automatic || picked) total++;
      else if (!planning && (!task.dueBy || task.dueBy>=periods[3].until ||
          !mine)) continue;
      if (!matchesFilters(task, scope)) continue;
      const parents = [];
      let root = task;
      while (root.parentId) {
        root = tasks.get(root.parentId);
        parents.unshift(root);
      }
      const sourceLabel = [scope==="family" ? "Family" : "Personal",categories.get(root.categoryId)]
        .filter(Boolean).join(" › ");
      const haystack = normalize([task.title,task.notes,sourceLabel,...parents.map(parent=>parent.title)].join(" "));
      if (!query.split(/\s+/).every(word => haystack.includes(word))) continue;
      const date = planning || automatic || picked ? today : task.dueBy;
      const dateInHeading = !planning && date===task.dueBy && date<periods[1].until;
      entries.push({scope,task,parents,sourceLabel,key,picked,automatic,date,dateInHeading});
    }
  }
  entries.sort((a, b) => displayOrder(a.task, b.task));
  completedToggle.hidden = true;
  searchStatus.classList.remove("visually-hidden");
  document.querySelector("#result-count").textContent = query ? String(entries.length) : "";
  updateSearchLabel();
  planButton.textContent = planning ? "Done" : "Choose tasks";
  planButton.setAttribute("aria-pressed", String(planning));
  document.querySelector("#day-summary").textContent = total + (total === 1 ? " task" : " tasks") + " for today";
  searchStatus.hidden = !planning || entries.length > 0;
  searchStatus.textContent = query || filtering() ? "No matches. Try clearing search or filters." : "No open tasks to choose from.";
  const trees = forMeTrees(entries);
  if (planning) {
    const rows = document.createElement("ul");
    rows.append(...trees.map(tree=>tree.row));
    return list.replaceChildren(rows);
  }
  list.replaceChildren(...periods.map(period=>forMeSection(period,
    trees.filter(tree=>tree.date>=period.first && tree.date<period.until),query)));
  if (query) updateForMeCount();
}
