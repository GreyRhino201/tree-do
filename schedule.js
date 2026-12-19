// Family activities use local civil dates and minutes after midnight.
// Keep a single record per series and expand only the dates in view.
const schedule = document.querySelector("#schedule");
const calendarGroup = document.querySelector("#calendar-category");
const blockDialog = document.querySelector("#block-dialog");
const blockForm = document.querySelector("#block-form");
const blockList = document.querySelector("#block-list");
const blockFold = document.querySelector("#blocks-fold");
const scheduleScroll = document.querySelector("#schedule-scroll");
const dayLayout = window.matchMedia?.("(max-width: 639px)") || { matches: false };
const scheduleMode = document.querySelector("#schedule-mode");
const monthMode = document.querySelector("#month-mode");
const padTime = n => String(n).padStart(2, "0");
const clockTime = minutes => padTime(Math.floor(minutes / 60)) + ":" + padTime(minutes % 60);
const weekdayLabels = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
let scrollToMinute;

function shiftDate(key, amount) {
  const date = asDay(key);
  date.setDate(date.getDate() + amount);
  return dayKey(date);
}

function weekday(key) {
  return (asDay(key).getDay() + 6) % 7;
}

function readBlocks(entries) {
  if (!Array.isArray(entries)) throw Error("Invalid calendar");
  const ids = new Set();
  return entries.map(item => {
    const { id, title, start, end, from, to, repeat, every, weekdays, taskId } = item;
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id) || typeof title !== "string" ||
        !title.trim() || title.length > 200 || !validDate(start) || !validDate(end) || end < start ||
        !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 1440 ||
        from >= to || from % 5 || to % 5 || !["", "day", "week", "month", "year"].includes(repeat) ||
        !Number.isInteger(every) || every < 1 || every > 365 ||
        (taskId != null && (!Number.isSafeInteger(taskId) || taskId < 1)) ||
        (repeat === "week" && (!Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7 ||
          weekdays.some(n => !Number.isInteger(n) || n < 0 || n > 6)))) throw Error("Invalid time block");
    ids.add(id);
    return { id, title, start, end, from, to, repeat, every,
      weekdays: repeat === "week" ? weekdays : [], taskId: taskId || undefined };
  });
}

function occursOn(block, key) {
  if (key < block.start || key > block.end) return false;
  if (!block.repeat) return key === block.start;
  const start = asDay(block.start);
  const date = asDay(key);
  const elapsed = Math.round((date - start) / 86400000);
  if (block.repeat === "day") return elapsed % block.every === 0;
  if (block.repeat === "week") {
    const weeks = Math.floor((elapsed + weekday(block.start)) / 7);
    return weeks % block.every === 0 && block.weekdays.includes(weekday(key));
  }
  const months = (date.getFullYear() - start.getFullYear()) * 12 + date.getMonth() - start.getMonth();
  const last = new Date(date);
  last.setMonth(date.getMonth() + 1, 0);
  return months % (block.every * (block.repeat === "year" ? 12 : 1)) === 0 &&
    date.getDate() === Math.min(start.getDate(), last.getDate());
}

function blocksOn(key) {
  if (currentList === "day") return [];
  return (board.blocks || []).filter(block => occursOn(block, key)).sort((a,b) => a.from - b.from);
}

function blockName(block) {
  return (block.taskId && board.tasks.find(task => task.id === block.taskId)?.title) || block.title;
}

function blockRow(block, showRange) {
  const button = document.createElement("button");
  button.className = "block-row";
  button.type = "button";
  button.textContent = blockName(block);
  const meta = document.createElement("small");
  const parts = [clockTime(block.from) + "–" + clockTime(block.to)];
  if (showRange) {
    if (block.repeat) {
      parts.push("Every " + (block.every === 1 ? block.repeat : block.every + " " + block.repeat + "s"));
      if (block.repeat === "week") parts.push(block.weekdays.map(i => weekdayLabels[i]).join(", "));
    }
    parts.push(block.start + (block.repeat ? " – " + block.end : ""));
  }
  meta.textContent = parts.join(" · ");
  button.append(meta);
  button.onclick = () => openBlock(block);
  return button;
}

function renderBlockCategory(query) {
  calendarGroup.hidden = currentList !== "family" || !board;
  if (calendarGroup.hidden) return 0;
  const words = query.split(/\s+/);
  const blocks = (board.blocks || []).filter(block => {
    const title = normalize("Calendar " + blockName(block));
    return words.every(word => title.includes(word));
  });
  if (query && blocks.length) setPanel(blockList, blockFold, true);
  blocks.sort((a,b) => a.start.localeCompare(b.start) || a.from - b.from);
  blockList.replaceChildren(...blocks.map(block => blockRow(block, true)));
  return blocks.length;
}

blockFold.onclick = () => setPanel(blockList, blockFold, blockFold.getAttribute("aria-expanded") !== "true", true);
document.querySelector("#add-block").onclick = () => openBlock();
document.querySelector("#open-schedule").onclick = () => showCalendar(true, true);

function scheduleVisible() {
  return !calendar.hidden && !schedule.hidden;
}

function resetSchedule() {
  if (blockDialog.open) blockDialog.close();
  blockForm.reset();
  blockTask.replaceChildren();
  editingBlock = undefined;
  eventForm = undefined;
  calendarGroup.hidden = true;
  blockList.replaceChildren();
  setPanel(blockList, blockFold, true);
  document.querySelector("#schedule-head").replaceChildren();
  document.querySelector("#schedule-body").replaceChildren();
}

function setScheduleMode(active) {
  document.querySelector("#calendar-modes").hidden = currentList === "day";
  schedule.hidden = !active;
  document.querySelector("#month-view").hidden = active;
  scheduleMode.textContent = dayLayout.matches ? "Day" : "Week";
  scheduleMode.setAttribute("aria-pressed", String(active));
  monthMode.setAttribute("aria-pressed", String(!active));
  add.setAttribute("aria-label", active ? "Add time block" : "New task");
  add.title = active ? "Add time block" : "New task";
  if (active) scrollToMinute = 7 * 60;
}

monthMode.onclick = () => showCalendar(true);
scheduleMode.onclick = () => showCalendar(true, true);
dayLayout.addEventListener?.("change", () => {
  scheduleMode.textContent = dayLayout.matches ? "Day" : "Week";
  if (scheduleVisible()) renderSchedule();
});
document.querySelector("#schedule-prev").onclick = () => selectDay(shiftDate(selectedDay, dayLayout.matches ? -1 : -7));
document.querySelector("#schedule-next").onclick = () => selectDay(shiftDate(selectedDay, dayLayout.matches ? 1 : 7));
document.querySelector("#schedule-today").onclick = () => {
  scrollToMinute = Math.max(0, new Date().getHours() * 60 - 60);
  selectDay(dayKey(new Date()));
};

// Overlapping entries share the available column, including simultaneous reminders.
function assignLanes(entries) {
  entries.sort((a,b) => a.from - b.from || b.to - a.to);
  let group = [], ends = [];
  function finish() {
    for (const entry of group) entry.lanes = ends.length;
    group = [];
    ends = [];
  }
  for (const entry of entries) {
    const start = Math.min(entry.from, 1430);
    if (ends.every(end => end <= start)) finish();
    const free = ends.findIndex(end => end <= start);
    entry.lane = free < 0 ? ends.length : free;
    ends[entry.lane] = Math.max(entry.to, entry.from + 10);
    group.push(entry);
  }
  finish();
}

function renderSchedule() {
  const head = document.querySelector("#schedule-head");
  const body = document.querySelector("#schedule-body");
  const count = dayLayout.matches ? 1 : 7;
  const first = count === 1 ? selectedDay : shiftDate(selectedDay, -weekday(selectedDay));
  const last = shiftDate(first, count - 1);
  googleRange(first,shiftDate(first,count));
  document.querySelector("#schedule-label").textContent = count === 1 ?
    fullDay.format(asDay(first)) : shortDay.format(asDay(first)) + " – " + shortDay.format(asDay(last)) + " " + last.slice(0,4);
  const oldScroll = scheduleScroll.scrollTop;
  schedule.style.setProperty("--columns", count);
  head.replaceChildren(document.createElement("div"));
  const scale = document.createElement("div");
  scale.className = "hour-scale";
  for (let h = 0; h < 24; h++) {
    const label = document.createElement("span");
    label.textContent = padTime(h) + ":00";
    scale.append(label);
  }
  body.replaceChildren(scale);
  const today = dayKey(new Date());
  for (let i = 0; i < count; i++) {
    const key = shiftDate(first, i);
    const heading = document.createElement("div");
    const day = document.createElement("button");
    day.type = "button";
    day.textContent = weekdayLabels[weekday(key)] + " " + Number(key.slice(-2));
    day.setAttribute("aria-label", "Add block on " + fullDay.format(asDay(key)));
    if (today === key) day.setAttribute("aria-current", "date");
    day.onclick = () => openBlock(null, key);
    heading.append(day);
    head.append(heading);
    const column = document.createElement("div");
    column.className = "schedule-column";
    column.dataset.date = key;
    column.onclick = event => {
      if (event.target !== column) return;
      const rect = column.getBoundingClientRect();
      const minute = Math.floor((event.clientY - rect.top) / rect.height * 288) * 5;
      openBlock(null, key, Math.min(1435, Math.max(0, minute)));
    };
    const entries = blocksOn(key).map(block => ({ from: block.from, to: block.to, block }));
    for (const event of googleOn(key)) {
      if (event.allDay) heading.append(googleRow(event));
      else entries.push({from:event.from,to:event.to,external:event});
    }
    for (const task of board.tasks) {
      if (!task.dueBy || task.done || !matchesFilters(task)) continue;
      const reminder = task.remind && (task.early ? shiftDate(task.dueBy, -1) : task.dueBy);
      if (reminder === key) {
        const [h,m] = task.remind.split(":").map(Number);
        entries.push({ from: h * 60 + m, to: h * 60 + m, task });
      } else if (task.dueBy === key) {
        const line = document.createElement("button");
        line.className = "all-day";
        line.textContent = line.title = task.title;
        line.onclick = () => openTaskDialog({ task });
        heading.append(line);
      }
    }
    assignLanes(entries);
    for (const entry of entries) {
      const { from, to, lane, lanes, block, task, external } = entry;
      const button = document.createElement("button");
      button.className = task ? "reminder-line" : "time-block";
      if (external) {
        button.classList.add("google-block");
        button.style.borderColor = external.colour || "var(--accent)";
      }
      const title = block ? blockName(block) : (external || task).title;
      const time = clockTime(from) + (task ? "" : "–" + clockTime(to));
      button.title = time + " " + title;
      button.setAttribute("aria-label", button.title);
      button.textContent = task ? time + ' ' + title : title;
      if (to - from >= 20) {
        const small = document.createElement("small");
        small.textContent = time;
        button.append(small);
      }
      button.style.top = "min(" + from / 14.4 + "%, 100% - 19px)";
      button.style.height = (to - from) / 14.4 + "%";
      button.style.left = lane * 100 / lanes + "%";
      button.style.width = 100 / lanes + "%";
      button.onclick = () => external ? googleDetail(external) : block ? openBlock(block, key) : openTaskDialog({ task });
      column.append(button);
    }
    body.append(column);
  }
  scheduleScroll.scrollTop = scrollToMinute == null ? oldScroll : scrollToMinute * 2;
  scrollToMinute = undefined;
}

const blockField = name => document.getElementById("block-" + name);
const blockTask = blockField("task");
const blockTitle = blockField("title");
const blockStart = blockField("start");
const blockEnd = blockField("end");
const blockRepeat = blockField("repeat");
const blockEvery = blockField("every");
const blockDays = blockField("days");
const blockError = blockField("error");
let editingBlock;

function clockFields(prefix) {
  const hour = document.getElementById(prefix + "-hour");
  const minute = document.getElementById(prefix + "-minute");
  for (let h = 0; h <= (prefix === "to" ? 24 : 23); h++) hour.add(new Option(padTime(h), h));
  for (let m = 0; m < 60; m += 5) minute.add(new Option(padTime(m), m));
  function update() {
    minute.disabled = hour.value === "24";
    if (minute.disabled) minute.value = "0";
  }
  hour.addEventListener("change", update);
  return {
    hour, minute,
    get value() { return Number(hour.value) * 60 + Number(minute.value); },
    set value(value) {
      hour.value = Math.floor(value / 60);
      minute.value = value % 60;
      update();
    }
  };
}
const startClock = clockFields("from");
const endClock = clockFields("to");
startClock.hour.onchange = startClock.minute.onchange = () => {
  if (endClock.value <= startClock.value) endClock.value = Math.min(1440, startClock.value + 60);
};
for (const label of weekdayLabels) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.onclick = () => button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
  blockDays.append(button);
}

function selectWeekdays(days) {
  [...blockDays.children].forEach((button,i) => button.setAttribute("aria-pressed", String(days.includes(i))));
}

function updateBlockFields() {
  blockTitle.disabled = blockTitle.hidden = Boolean(blockTask.value);
  const repeat = blockRepeat.value;
  blockDays.hidden = repeat !== "week";
  blockField("interval").hidden = blockEvery.disabled = !repeat;
  blockField("until").hidden = blockEnd.disabled = !repeat;
  blockEnd.required = Boolean(repeat);
  blockEnd.min = blockStart.value;
  blockField("unit").textContent = repeat + (blockEvery.value === "1" ? "" : "s");
  document.querySelector("#series-note").hidden = !repeat;
}
blockTask.onchange = blockRepeat.onchange = blockEvery.oninput = updateBlockFields;
blockStart.onchange = () => {
  if (validDate(blockStart.value)) {
    if (blockRepeat.value !== "week" || !editingBlock) selectWeekdays([weekday(blockStart.value)]);
    if (blockEnd.value < blockStart.value) blockEnd.value = "";
  }
  updateBlockFields();
};

function openBlock(block = null, date = calendar.hidden ? dayKey(new Date()) : selectedDay, minute = 540) {
  if (saving || loading || currentList === "day" || !board) return;
  editingBlock = block;
  prepareEventForm(Boolean(block));
  blockField("heading").textContent = block ? "Edit time block" : blockCalendar.value ? "New Google event" : "New time block";
  blockField("delete").hidden = !block;
  blockError.textContent = "";
  blockTask.replaceChildren(new Option("Standalone activity", ""));
  for (const task of board.tasks) {
    if (!task.done || task.id === block?.taskId) blockTask.add(new Option(task.title, task.id));
  }
  blockTask.value = block?.taskId || "";
  if (blockTask.selectedIndex < 0) blockTask.selectedIndex = 0;
  blockTitle.value = block ? blockName(block) : "";
  blockStart.value = block?.start || date;
  blockEnd.value = block?.repeat ? block.end : "";
  startClock.value = block?.from ?? minute;
  endClock.value = block?.to ?? Math.min(1440, minute + 60);
  blockRepeat.value = block?.repeat || "";
  blockEvery.value = block?.every || 1;
  selectWeekdays(block?.repeat === "week" ? block.weekdays : [weekday(blockStart.value)]);
  updateBlockFields();
  blockDialog.showModal();
  blockDialog.scrollTop = 0;
}

async function changeBlock(value) {
  const original = editingBlock;
  blockError.textContent = "";
  const ok = await save((tasks, categories, changed, next) => {
    const blocks = next.blocks ??= [];
    if (value?.taskId) requireUnchanged(tasks.some(task => task.id === value.taskId));
    if (!original) return appendItem(blocks, value);
    const index = blocks.findIndex(item => item.id === original.id);
    requireUnchanged(JSON.stringify(blocks[index]) === JSON.stringify(original));
    if (value) blocks[index] = { id: original.id, ...value };
    else blocks.splice(index, 1);
  });
  if (!ok) {
    blockError.textContent = notice.textContent || "Couldn't save changes. Please try again.";
    return;
  }
  blockDialog.close();
  if (value && calendar.hidden) setPanel(blockList, blockFold, true);
  if (value && !calendar.hidden) {
    if (scheduleVisible()) scrollToMinute = Math.max(0, value.from - 45);
    selectDay(occursOn(value, selectedDay) ? selectedDay : firstOccurrence(value));
  }
}

function firstOccurrence(value) {
  if (value.repeat !== "week") return value.start;
  const offset = weekday(value.start);
  const days = value.weekdays.map(day => day >= offset ? day - offset : 7 * value.every + day - offset);
  return shiftDate(value.start, Math.min(...days));
}

blockForm.onsubmit = event => {
  event.preventDefault();
  if (saving) return;
  const repeat = blockRepeat.value;
  const value = {
    title: blockTask.value ? blockTask.selectedOptions[0].textContent : blockTitle.value.trim(),
    taskId: Number(blockTask.value) || undefined,
    from: startClock.value, to: endClock.value, start: blockStart.value,
    end: repeat ? blockEnd.value : blockStart.value, repeat,
    every: repeat ? Number(blockEvery.value) : 1,
    weekdays: [...blockDays.children].flatMap((b,i) => b.getAttribute("aria-pressed") === "true" ? [i] : [])
  };
  if (!value.title) blockError.textContent = "Enter an activity name.";
  else if (value.to <= value.from) blockError.textContent = "Choose an end time after the start time.";
  else if (repeat === "week" && (!value.weekdays.length || firstOccurrence(value) > value.end))
    blockError.textContent = "Choose a weekday within the date range.";
  else if (editingBlock) changeBlock(value);
  else submitEvent(value);
};
blockField("delete").onclick = () => {
  if (!saving && editingBlock && confirm(editingBlock.repeat ? "Delete the entire series?" : "Delete this time block?")) changeBlock(null);
};
blockField("close").onclick = blockField("cancel").onclick = () => { if (!saving) blockDialog.close(); };
blockDialog.oncancel = event => { if (saving) event.preventDefault(); };
