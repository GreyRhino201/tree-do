const longPressMs = 420;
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
  clearTimeout(hold.openTimer);
  for (const [container, entry] of hold.opened) {
    clearTimeout(entry.closeTimer);
    setPanel(entry.panel, entry.toggle, false);
  }
  hold.extra?.remove();
  document.body.classList.remove("moving-tasks");
  if (hold.row.hasPointerCapture(hold.pointer)) hold.row.releasePointerCapture(hold.pointer);
}

function startTaskHold(event, row, onLift) {
  if (!event.isPrimary || event.button !== 0 || !event.target.closest(".task-title") ||
      row.classList.contains("actions-open") || saving || loading || taskHold) return;
  const hold = taskHold = {
    opened: new Map(), row, pointer: event.pointerId, id: Number(row.dataset.id),
    x: event.clientX, y: event.clientY
  };
  hold.timer = setTimeout(() => {
    if (!row.isConnected || saving || loading || taskDialog.open || settingsOpen) return cancelTaskHold();
    onLift();
    closeOpenRow?.();
    row.setPointerCapture(hold.pointer);
    row.classList.add("moving-task");
    document.body.classList.add("moving-tasks");
    hold.active = true;
    if (!list.querySelector('section[data-category="0"]:not([hidden])')) {
      const extra = hold.extra = document.createElement("div");
      extra.className = "drop-uncategorized";
      extra.textContent = "Uncategorized";
      list.after(extra);
    }
    previewDrop(hold);
  }, longPressMs);
}

function dropAt(hold, hit = document.elementFromPoint(hold.x, hold.y)) {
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
  if (hit === hold.extra) return { marker: hit, categoryId: 0 };
  if (!list.contains(hit)) return;
  const heading = hit.closest(".category-heading");
  if (heading) return { marker: heading, categoryId: Number(heading.parentElement.dataset.category) };
  if (!hit.closest(".task-surface, .task-branch > button")) return;
  const target = hit.closest("li[data-id]");
  if (!target) return;
  const surface = target.firstElementChild;
  const rect = surface.getBoundingClientRect();
  const fraction = (hold.y - rect.top) / rect.height;
  const id = Number(target.dataset.id);
  const childButton = hit.closest(".task-branch > button");
  if (childButton || (fraction >= .3 && fraction <= .7)) {
    if (!fitsBranch(board.tasks, hold.id, id)) return;
    return { marker: childButton || surface, parentId: id };
  }
  const parent = target.parentElement.closest("li[data-id]");
  const parentId = parent ? Number(parent.dataset.id) : undefined;
  if (!fitsBranch(board.tasks, hold.id, parentId)) return;
  if (target.dataset.done !== hold.row.dataset.done) return;
  const after = fraction > .7;
  return { marker: target, anchorId: id, after, parentId,
    categoryId: Number(target.closest("section").dataset.category) };
}

// Peek without changing the saved expansion state. Each open ancestor has
// its own grace period so moving into a child keeps the whole path visible.
function trackHover(hold, hit, drop) {
  for (const [container, entry] of hold.opened) {
    if (container.contains(hit)) {
      clearTimeout(entry.closeTimer);
      entry.closeTimer = null;
    } else if (!entry.closeTimer) {
      entry.closeTimer = setTimeout(() => {
        hold.opened.delete(container);
        setPanel(entry.panel, entry.toggle, false, true);
        // Closing a branch can move the next drop target under a still pointer.
        const refresh = () => { if (taskHold === hold) previewDrop(hold); };
        const animation = transitions.get(entry.panel);
        if (animation) animation.addEventListener("finish", refresh, { once: true });
        else refresh();
      }, 1000);
    }
  }

  const toggle = !drop?.anchorId && drop?.marker.querySelector(".task-fold[aria-expanded=false], .category-fold[aria-expanded=false]");
  if (!toggle) {
    clearTimeout(hold.openTimer);
    hold.hover = null;
    return;
  }
  if (hold.hover === toggle) return;
  clearTimeout(hold.openTimer);
  hold.hover = toggle;
  const panel = document.getElementById(toggle.getAttribute("aria-controls"));
  if (!panel?.querySelector(":scope > li:not([hidden]), :scope > ul > li:not([hidden])")) return;
  hold.openTimer = setTimeout(() => {
    if (taskHold !== hold || !drop.marker.contains(document.elementFromPoint(hold.x, hold.y))) return;
    hold.opened.set(panel.parentElement, { panel, toggle });
    setPanel(panel, toggle, true, true);
  }, 1000);
}

function previewDrop(hold) {
  const hit = document.elementFromPoint(hold.x, hold.y);
  const drop = dropAt(hold, hit);
  hold.marker?.classList.remove("drop-before", "drop-after", "drop-inside");
  hold.marker = drop?.marker;
  hold.marker?.classList.add(drop.anchorId ? (drop.after ? "drop-after" : "drop-before") : "drop-inside");
  trackHover(hold, hit, drop);
}

function scrollWhileDragging() {
  const hold = taskHold;
  if (!hold?.active) return;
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
  if (!hold.active) {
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
  if (taskHold?.active && event.cancelable) event.preventDefault();
}, { passive: false });
list.addEventListener("contextmenu", event => {
  if (taskHold && event.target.closest(".task-title")) event.preventDefault();
});
document.addEventListener("pointerup", event => {
  const hold = taskHold;
  if (event.pointerId !== hold?.pointer) return;
  hold.x = event.clientX;
  hold.y = event.clientY;
  const drop = hold.active && hold.moved && dropAt(hold);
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

// Keep times relative to the displayed day, so a continuation moves the
// complete event and a resize changes only its real start or end.
function eventBounds(entry,day) {
  const {block,external} = entry;
  if (block) {
    const offset = daysBetween(day,block.occurrence)*1440;
    return {start:offset+block.original.from,end:offset+(block.spanDays || 0)*1440+block.original.to};
  }
  function minutes(value) {
    if (external.allDay) return daysBetween(day,value)*1440;
    const date = new Date(value);
    return daysBetween(day,dayKey(date))*1440+date.getHours()*60+date.getMinutes();
  }
  return {start:minutes(external.start),end:minutes(external.end)};
}

function eventRangeAt(day,start,end) {
  const first = Math.floor(start/1440);
  const last = Math.ceil(end/1440)-1;
  return {start:shiftDate(day,first),finish:shiftDate(day,last),from:start-first*1440,to:end-last*1440};
}

let calendarHold;
function cancelCalendarHold() {
  const hold = calendarHold;
  if (!hold) return;
  calendarHold = null;
  clearTimeout(hold.timer);
  if (hold.frame) cancelAnimationFrame(hold.frame);
  hold.button.classList.remove("lifted-event");
  hold.preview?.remove();
  hold.label?.remove();
  if (hold.button.hasPointerCapture?.(hold.pointer)) hold.button.releasePointerCapture(hold.pointer);
}

function calendarGrip(button,y,start,end,allDay) {
  if (allDay) return "move";
  const rect = button.getBoundingClientRect();
  const edge = Math.min(12,rect.height*.25);
  if (start>=0 && y-rect.top<edge) return "start";
  if (end<=1440 && rect.bottom-y<edge) return "end";
  return "move";
}

function enableCalendarDrag(button,entry,day,column) {
  if (entry.external && !entry.external.edit) return;
  const allDay = (entry.block || entry.external).allDay;
  if (allDay && (colourView || dayLayout.matches)) return;
  const {start,end} = eventBounds(entry,day);
  if (end<=start) return;
  button.classList.add("draggable-event");
  let suppress = false;
  button.addEventListener("click",event=>{
    if (suppress && event.detail) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  },true);
  button.oncontextmenu = event=>event.preventDefault();
  button.onpointermove = event=>{
    if (event.pointerType!=="mouse" || calendarHold) return;
    button.style.cursor = calendarGrip(button,event.clientY,start,end,allDay)==="move" ? "grab" : "ns-resize";
  };
  button.onpointerdown = event=>{
    suppress = false;
    if (!event.isPrimary || event.button!==0 || saving || loading || calendarHold) return;
    const mode = calendarGrip(button,event.clientY,start,end,allDay);
    const hold = calendarHold = {button,entry,day,column,allDay,start,end,mode,pointer:event.pointerId,
      x:event.clientX,y:event.clientY,originX:event.clientX,originY:event.clientY,scroll:scheduleScroll.scrollTop};
    hold.timer = setTimeout(()=>{
      if (!button.isConnected || saving || loading || !scheduleVisible() || settingsOpen) return cancelCalendarHold();
      button.setPointerCapture(hold.pointer);
      suppress = true;
      button.classList.add("lifted-event");
      hold.preview = document.createElement("div");
      hold.preview.className = "event-preview";
      hold.label = document.createElement("div");
      hold.label.className = "drag-time";
      document.body.append(hold.preview,hold.label);
      previewCalendarDrop(hold);
    },longPressMs);
  };
}

function previewCalendarDrop(hold) {
  const {column,day,x,y,allDay,mode,start,end,preview,label} = hold;
  const area = (allDay ? scheduleHead : scheduleScroll).getBoundingClientRect();
  const columns = [...document.querySelectorAll(".schedule-column")];
  const target = colourView ? column : columns.find(element=>{
    const rect = element.getBoundingClientRect();
    return x>=rect.left && x<rect.right;
  });
  const invalid = !target || x<area.left || x>area.right || y<area.top-12 || y>area.bottom+12;
  preview.hidden = label.hidden = invalid;
  hold.range = null;
  if (invalid) return;
  const rect = target.getBoundingClientRect();
  const delta = y-hold.originY+scheduleScroll.scrollTop-hold.scroll;
  const minutes = allDay ? 0 : Math.round(delta*288/rect.height)*5;
  const key = target.dataset.date;
  // Express both ends relative to the hovered column. During a resize the
  // opposite end stays on its original day, even across a week-view column.
  const shift = daysBetween(day,key)*1440;
  let from = mode==="end" ? start-shift : start+minutes;
  let to = mode==="start" ? end-shift : end+minutes;
  if (mode==="start") from = Math.max(0,Math.min(1435,from));
  if (mode==="end") to = Math.max(5,Math.min(1440,to));
  if (from>=to || (mode!=="move" && to-from<5)) {
    preview.hidden = label.hidden = true;
    return;
  }
  const range = eventRangeAt(key,from,to);
  if (from+shift!==start || to+shift!==end) hold.range = range;
  const original = hold.button.getBoundingClientRect();
  const top = allDay ? original.top : Math.max(area.top,rect.top+Math.max(0,from)*rect.height/1440);
  const bottom = allDay ? original.bottom : Math.min(area.bottom,rect.top+Math.min(1440,to)*rect.height/1440);
  Object.assign(preview.style,{left:rect.left+"px",width:rect.width+"px",top:top+"px",height:Math.max(4,bottom-top)+"px"});
  const time = mode==="start" ? clockTime(range.from) : mode==="end" ? clockTime(range.to) :
    clockTime(range.from)+"–"+clockTime(range.to);
  label.textContent = (mode==="move" ? shortDay.format(asDay(key)) : mode==="start" ? "Start" : "End")+(allDay ? "" : " · "+time);
  label.style.left = Math.max(4,Math.min(innerWidth-label.offsetWidth-4,x-label.offsetWidth/2))+"px";
  label.style.top = Math.max(4,Math.min(top-34,y-56))+"px";
}

function scrollCalendarDrag() {
  const hold = calendarHold;
  if (!hold?.preview || hold.allDay) return;
  hold.frame = null;
  const rect = scheduleScroll.getBoundingClientRect();
  const distance = 16;
  const dy = hold.y-rect.top<distance && hold.y<hold.originY-5 ? -1 :
    rect.bottom-hold.y<distance && hold.y>hold.originY+5 ? 1 : 0;
  if (!dy || hold.preview.hidden) {
    hold.edgeSince = null;
    return;
  }
  // Briefly crossing the edge during a precise resize should not scroll.
  hold.edgeSince ??= performance.now();
  if (performance.now()-hold.edgeSince<250) {
    hold.frame = requestAnimationFrame(scrollCalendarDrag);
    return;
  }
  const before = scheduleScroll.scrollTop;
  scheduleScroll.scrollTop += dy*(compactSchedule ? 2 : 4);
  if (before===scheduleScroll.scrollTop) return;
  previewCalendarDrop(hold);
  hold.frame = requestAnimationFrame(scrollCalendarDrag);
}

document.addEventListener("pointermove",event=>{
  const hold = calendarHold;
  if (!hold || event.pointerId!==hold.pointer) return;
  const distance = Math.hypot(event.clientX-hold.originX,event.clientY-hold.originY);
  if (!hold.preview) {
    if (distance>=8) cancelCalendarHold();
    return;
  }
  if (!hold.moved && distance<4) return;
  hold.moved = true;
  hold.x = event.clientX;
  hold.y = event.clientY;
  previewCalendarDrop(hold);
  if (!hold.frame) hold.frame = requestAnimationFrame(scrollCalendarDrag);
},true);
document.addEventListener("pointerup",event=>{
  const hold = calendarHold;
  if (!hold || event.pointerId!==hold.pointer) return;
  if (hold.preview && hold.moved) {
    hold.x = event.clientX;
    hold.y = event.clientY;
    previewCalendarDrop(hold);
  }
  cancelCalendarHold();
  if (hold.range && hold.button.isConnected && !saving && !loading) commitCalendarDrop(hold.entry,hold.range);
},true);
document.addEventListener("pointerdown",event=>{
  if (calendarHold && event.pointerId!==calendarHold.pointer) cancelCalendarHold();
},true);
document.addEventListener("pointercancel",cancelCalendarHold);
document.addEventListener("keydown",event=>{ if (event.key==="Escape") cancelCalendarHold(); });
window.addEventListener("blur",cancelCalendarHold);
document.addEventListener("visibilitychange",cancelCalendarHold);
document.getElementById("schedule-grid").addEventListener("touchmove",event=>{
  if (calendarHold?.preview && event.cancelable) event.preventDefault();
},{passive:false});
