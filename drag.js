// A drop points to a parent or category, optionally beside an existing sibling.
function fitsBranch(tasks, id, parentId) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  let depth = 0;
  while (parentId != null) {
    if (parentId === id || !byId.has(parentId) || ++depth > 2) return false;
    parentId = byId.get(parentId).parentId;
  }
  if (!depth) return true;
  const children = new Set(tasks.filter(task => task.parentId === id).map(task => task.id));
  if (depth === 2) return children.size === 0;
  return !tasks.some(task => children.has(task.parentId));
}

function placeTask(tasks, categories, id, drop, original, scope) {
  const { parentId, categoryId, anchorId, after } = drop;
  function unchanged(key) {
    const before = original.find(task => task.id === key);
    const item = tasks.find(task => task.id === key);
    requireUnchanged(before && item && before.parentId === item.parentId &&
      before.categoryId === item.categoryId && before.done === item.done &&
      before.position === item.position && before.childPosition === item.childPosition);
    return item;
  }
  const task = unchanged(id);
  const oldParent = task.parentId;
  if (parentId != null) unchanged(parentId);
  else requireUnchanged(!categoryId || categories.some(category => category.id === categoryId));
  requireUnchanged(fitsBranch(tasks, id, parentId));
  const siblings = tasks.filter(item => item.id !== id &&
    (parentId == null ? inCategory(item, categoryId) : item.parentId === parentId)).sort(compareTasks);
  let index = siblings.length;
  if (anchorId != null) {
    const anchor = unchanged(anchorId);
    requireUnchanged(anchor.done === task.done);
    index = siblings.indexOf(anchor);
    requireUnchanged(index >= 0);
    if (after) index++;
  }
  siblings.splice(index, 0, task);
  delete task.parentId;
  delete task.categoryId;
  delete task.position;
  delete task.childPosition;
  if (parentId != null) task.parentId = parentId;
  else if (categoryId) task.categoryId = categoryId;
  // Older clients reject root positions on subtasks. Keep their order separate.
  const key = parentId == null ? "position" : "childPosition";
  siblings.forEach((item, position) => { item[key] = position; });
  if (oldParent !== parentId) {
    updateParents(tasks, parentId, scope);
    updateParents(tasks, oldParent, scope);
  }
}

let taskHold;
function cancelTaskHold() {
  const hold = taskHold;
  if (!hold) return;
  taskHold = undefined;
  clearTimeout(hold.timer);
  cancelAnimationFrame(hold.frame);
  hold.marker?.classList.remove("drop-before", "drop-after", "drop-inside");
  hold.row.classList.remove("moving-task");
  hold.ghost?.remove();
  hold.extra?.remove();
  document.body.classList.remove("moving-tasks");
  if (hold.row.hasPointerCapture(hold.pointer)) hold.row.releasePointerCapture(hold.pointer);
}

function startTaskHold(event, row, onLift) {
  if (!event.isPrimary || event.button !== 0 || !event.target.closest(".task-title") ||
      row.classList.contains("actions-open") || saving || loading || taskHold) return;
  const hold = taskHold = {
    row, pointer: event.pointerId, id: Number(row.dataset.id),
    x: event.clientX, y: event.clientY
  };
  hold.timer = setTimeout(() => {
    if (!row.isConnected || saving || loading || taskDialog.open || settingsOpen) return cancelTaskHold();
    onLift();
    closeOpenRow?.();
    row.setPointerCapture(hold.pointer);
    row.classList.add("moving-task");
    document.body.classList.add("moving-tasks");
    const ghost = hold.ghost = document.createElement("div");
    ghost.className = "move-preview";
    ghost.setAttribute("role", "status");
    ghost.textContent = "Move · " + row.dataset.title;
    document.body.append(ghost);
    if (!list.querySelector('section[data-category="0"]:not([hidden])')) {
      const extra = hold.extra = document.createElement("div");
      extra.className = "drop-uncategorized";
      extra.textContent = "Uncategorized";
      list.after(extra);
    }
    previewDrop(hold);
  }, 420);
}

function dropAt(hold) {
  let hit = document.elementFromPoint(hold.x, hold.y);
  // Aiming directly between rows can land in the narrow gap outside either row.
  if (hit && list.contains(hit) && !hit.closest(".task-surface, .category-heading, button")) {
    for (const offset of [4, -4]) {
      const near = document.elementFromPoint(hold.x, hold.y + offset);
      if (near?.closest(".task-surface") && !hold.row.contains(near)) {
        hit = near;
        break;
      }
    }
  }
  if (!hit || hold.row.contains(hit)) return;
  if (hit === hold.extra) return { marker: hit, categoryId: 0, label: "Move to Uncategorized" };
  if (!list.contains(hit)) return;
  const heading = hit.closest(".category-heading");
  if (heading) return { marker: heading, categoryId: Number(heading.parentElement.dataset.category),
    label: "Move to " + heading.querySelector(".category-fold").textContent };
  if (!hit.closest(".task-surface, .task-branch > button")) return;
  const target = hit.closest("li[data-id]");
  if (!target) return;
  const surface = target.firstElementChild;
  const rect = surface.getBoundingClientRect();
  const fraction = (hold.y - rect.top) / rect.height;
  const id = Number(target.dataset.id);
  const name = target.dataset.title;
  const childButton = hit.closest(".task-branch > button");
  if (childButton || (fraction >= .3 && fraction <= .7)) {
    if (!fitsBranch(board.tasks, hold.id, id)) return { label: "Maximum of three levels" };
    return { marker: childButton || surface, parentId: id, label: "Under " + name };
  }
  const parent = target.parentElement.closest("li[data-id]");
  const parentId = parent ? Number(parent.dataset.id) : undefined;
  if (!fitsBranch(board.tasks, hold.id, parentId)) return { label: "Maximum of three levels" };
  if (target.dataset.done !== hold.row.dataset.done) return { label: "Keep completed tasks together" };
  const after = fraction > .7;
  return { marker: after ? target : surface, anchorId: id, after, parentId,
    categoryId: Number(target.closest("section").dataset.category), label: (after ? "After " : "Before ") + name };
}

function previewDrop(hold) {
  const drop = dropAt(hold);
  hold.marker?.classList.remove("drop-before", "drop-after", "drop-inside");
  hold.marker = drop?.marker;
  hold.marker?.classList.add(drop.anchorId ? (drop.after ? "drop-after" : "drop-before") : "drop-inside");
  const hint = drop?.label || (hold.moved ? "Release to cancel" : "Move · " + hold.row.dataset.title);
  if (hold.ghost.textContent !== hint) hold.ghost.textContent = hint;
  const x = Math.max(12, Math.min(hold.x - hold.ghost.offsetWidth / 2, innerWidth - hold.ghost.offsetWidth - 12));
  hold.ghost.style.left = x + "px";
  hold.ghost.style.top = (hold.y < 85 ? hold.y + 32 : hold.y - 72) + "px";
}

function scrollWhileDragging() {
  const hold = taskHold;
  if (!hold?.ghost) return;
  hold.frame = null;
  const speed = hold.y < 90 ? hold.y - 90 : Math.max(0, hold.y - innerHeight + 60);
  if (!speed) return;
  const before = scrollY;
  window.scrollBy(0, Math.sign(speed) * Math.ceil(Math.min(14, Math.abs(speed) / 4)));
  if (scrollY !== before) {
    previewDrop(hold);
    hold.frame = requestAnimationFrame(scrollWhileDragging);
  }
}

async function commitDrop(id, drop) {
  const original = board.tasks;
  const scope = currentList;
  const saved = await save((tasks, categories) => placeTask(tasks, categories, id, drop, original, scope),
    id, ".task-title", { message: "Task moved." });
  if (!saved) return;
  let task = board.tasks.find(item => item.id === id);
  while (task.parentId != null) {
    expanded.add(task.parentId);
    searchFolds.set(task.parentId, true);
    task = board.tasks.find(item => item.id === task.parentId);
  }
  collapsedCategories.delete(task.categoryId || 0);
  searchCategories.delete(task.categoryId || 0);
  if (sortOrder.value && drop.anchorId) {
    sortOrder.value = "";
    configureFilters();
    render();
  } else filterTasks();
  const target = list.querySelector('li[data-id="' + id + '"] .task-title');
  if (target?.closest("[hidden]")) {
    resetSearch();
    if (filtering()) { resetFilters(); render(); }
  }
  list.querySelector('li[data-id="' + id + '"] .task-title')?.focus();
}

document.addEventListener("pointermove", event => {
  const hold = taskHold;
  if (event.pointerId !== hold?.pointer) return;
  if (!hold.ghost) {
    if (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) >= 8) cancelTaskHold();
    return;
  }
  hold.moved = true;
  hold.x = event.clientX;
  hold.y = event.clientY;
  previewDrop(hold);
  if (!hold.frame) hold.frame = requestAnimationFrame(scrollWhileDragging);
}, true);

// Let ordinary vertical swipes scroll until the hold has actually lifted a task.
list.addEventListener("touchmove", event => {
  if (taskHold?.ghost && event.cancelable) event.preventDefault();
}, { passive: false });
list.addEventListener("contextmenu", event => {
  if (taskHold && event.target.closest(".task-title")) event.preventDefault();
});
document.addEventListener("pointerup", event => {
  const hold = taskHold;
  if (event.pointerId !== hold?.pointer) return;
  hold.x = event.clientX;
  hold.y = event.clientY;
  const drop = hold.ghost && hold.moved && dropAt(hold);
  cancelTaskHold();
  if (drop?.marker) commitDrop(hold.id, drop);
}, true);
document.addEventListener("pointercancel", event => {
  if (event.pointerId === taskHold?.pointer) cancelTaskHold();
});
document.addEventListener("pointerdown", event => {
  if (taskHold && event.pointerId !== taskHold.pointer) cancelTaskHold();
}, true);
document.addEventListener("keydown", event => {
  if (event.key === "Escape") cancelTaskHold();
});
window.addEventListener("blur", cancelTaskHold);
document.addEventListener("visibilitychange", cancelTaskHold);
