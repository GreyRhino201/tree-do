// Family activities use local civil dates and minutes after midnight.
// Keep a single record per series and expand only the dates in view.
const schedule = document.querySelector("#schedule");
const calendarGroup = document.querySelector("#calendar-category");
const blockDialog = document.querySelector("#block-dialog");
const blockForm = document.querySelector("#block-form");
const blockList = document.querySelector("#block-list");
const blockFold = document.querySelector("#blocks-fold");
const scheduleScroll = document.querySelector("#schedule-scroll");
const dayLayout = window.matchMedia?.("(max-width: 639px), (max-height: 480px) and (max-width: 960px)") || { matches: false };
const scheduleMode = document.querySelector("#schedule-mode");
const monthMode = document.querySelector("#month-mode");
const padTime = n => String(n).padStart(2, "0");
const clockTime = minutes => padTime(Math.floor(minutes / 60)) + ":" + padTime(minutes % 60);
const weekdayLabels = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
let scrollToMinute;
const densityButton = document.getElementById("schedule-density");
const densityKey = "tree-do-schedule-density";
let compactSchedule = true;
try { compactSchedule = localStorage.getItem(densityKey) !== "expanded"; } catch {}

function updateDensity() {
  schedule.classList.toggle("compact",compactSchedule);
  densityButton.title = compactSchedule ? "Expand calendar" : "Compact calendar";
  densityButton.setAttribute("aria-label",densityButton.title);
}
updateDensity();

densityButton.onclick = () => {
  // Anchor the middle of the visible time range, even when the new scale
  // fits all 24 hours and the browser has to clamp the scroll position.
  const centre = (scheduleScroll.scrollTop + scheduleScroll.clientHeight/2) /
    Math.max(1,scheduleScroll.scrollHeight);
  compactSchedule = !compactSchedule;
  updateDensity();
  try { localStorage.setItem(densityKey,compactSchedule ? "compact" : "expanded"); } catch {}
  renderSchedule();
  scheduleScroll.scrollTop = centre * scheduleScroll.scrollHeight - scheduleScroll.clientHeight/2;
};

function updateTodayIcons() {
  for (const label of document.querySelectorAll(".today-icon text")) label.textContent = new Date().getDate();
}

// Measure the full label and time, including on resize and when overlapping
// entries split a column. Hidden times remain in the button's accessible name.
const compactLabels = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(entries => {
  for (const {target,contentRect} of entries) {
    const title = target.querySelector(".event-title");
    const time = target.querySelector("small");
    const inline = title.scrollWidth + 4 + time.scrollWidth <= contentRect.width;
    const below = !inline && contentRect.height >= 34 && time.scrollWidth <= contentRect.width;
    target.classList.toggle("time-below",below);
    target.classList.toggle("title-only",!inline && !below);
  }
});

function compactLabel(button,title,time,task) {
  const name = document.createElement("span");
  name.className = "event-title";
  name.textContent = title;
  const stamp = document.createElement("small");
  stamp.textContent = time;
  if (task) button.append(stamp," ",name);
  else button.append(name,stamp);
  compactLabels?.observe(button);
}


function shiftDate(key, amount) {
  const date = asDay(key);
  date.setDate(date.getDate() + amount);
  return dayKey(date);
}

// Date spans count local calendar boundaries, including across clock changes.
function daysBetween(first, last) {
  return (Date.parse(last) - Date.parse(first)) / 86400000;
}

function eventRange(start, finish) {
  function sync() {
    finish.min = start.value;
    start.dataset.previous = start.value;
  }
  function move() {
    if (!validDate(start.value)) return;
    const old = start.dataset.previous;
    const span = validDate(old) && validDate(finish.value) ? daysBetween(old,finish.value) : 0;
    finish.value = shiftDate(start.value,Math.max(0,span));
    sync();
  }
  return {sync,move};
}

function weekday(key) {
  return (asDay(key).getDay() + 6) % 7;
}

// Keys match Google Calendar's standard event colour IDs. Empty inherits
// the selected calendar colour (or the Tree Do theme for local blocks).
const eventColours = new Map([
  ["", ["Default", "var(--accent)"]],
  ["1", ["Lavender", "#7986cb"]], ["2", ["Sage", "#33b679"]],
  ["3", ["Grape", "#8e24aa"]], ["4", ["Flamingo", "#e67c73"]],
  ["5", ["Banana", "#f6bf26"]], ["6", ["Tangerine", "#f4511e"]],
  ["7", ["Peacock", "#039be5"]], ["8", ["Graphite", "#616161"]],
  ["9", ["Blueberry", "#3f51b5"]], ["10", ["Basil", "#0b8043"]],
  ["11", ["Tomato", "#d50000"]]
]);

function eventColour(item) {
  return eventColours.get(item.colorId)?.[1] || item.colour || "var(--accent)";
}

function eventSwatch(key) {
  const [title,colour] = eventColours.get(key);
  const button = document.createElement("button");
  button.type = "button";
  button.value = key;
  button.title = key ? title : "Calendar default";
  button.setAttribute("aria-label",button.title);
  button.style.setProperty("--swatch",colour);
  return button;
}

function colourPicker(id) {
  const host = document.getElementById(id);
  const label = document.createElement("span");
  label.textContent = "Colour";
  const name = document.createElement("small");
  label.append(name);
  const options = document.createElement("div");
  host.append(label,options);
  let value;
  function select(key) {
    value = eventColours.has(key) ? key : "";
    const people = host.dataset.family==="true" ? members : [];
    const assigned = people.find(p=>p.colorId && p.colorId===value);
    name.textContent = assigned ? assigned.name || (assigned.id===userId ? "Me" : assigned.letter) : eventColours.get(value)[0];
    for (const button of options.children) button.setAttribute("aria-pressed",String(button.value===value));
  }
  for (const key of eventColours.keys()) {
    const button = eventSwatch(key);
    button.onclick = () => select(key);
    options.append(button);
  }
  return {
    get value() { return value; },
    select,
    setDefault(colour) {
      options.firstChild.style.setProperty("--swatch",colour || "var(--accent)");
    },
    reset(item, family = currentList==="family") {
      host.dataset.family = String(family);
      label.firstChild.textContent = family ? "Assign to" : "Colour";
      for (const button of options.children) {
        const person = family && members.find(p=>p.colorId && p.colorId===button.value);
        button.textContent = person ? person.letter : "";
        button.title = (person ? memberName(person)+" · " : "")+eventColours.get(button.value)[0];
        button.setAttribute("aria-label",button.title);
        button.style.color = person ? initialInk(person.colour) : "";
      }
      select(item?.colorId);
      this.setDefault(item?.colour);
    }
  };
}

const blockColour = colourPicker("block-colour");
const googleColour = colourPicker("google-event-colour");

const colourMode = document.getElementById("colour-mode");
const columnOptions = document.getElementById("column-options");
const addColumn = document.getElementById("add-column");
const columnError = document.getElementById("column-error");
let colourView = false;
let calendarColumns = [];

const retryColumns = document.getElementById("retry-columns");
let personalColumns;
let columnRequest = 0;
let columnLoadError = false;

function columnName(group) {
  return group.name.trim() || group.keys.map(key=>eventColours.get(key)[0]).join(" + ") || "Column name";
}

function legacyColumns() {
  const groups = [], used = new Set();
  try {
    const stored = JSON.parse(localStorage.getItem("tree-do-calendar-columns/" + userId));
    if (Array.isArray(stored)) for (const group of stored) {
      if (!Array.isArray(group?.keys) || typeof group.name!=="string") continue;
      const keys = [...new Set(group.keys)].filter(key=>eventColours.has(key) && !used.has(key));
      keys.forEach(key=>used.add(key));
      if (keys.length) groups.push({name:group.name.slice(0,40),keys});
    }
  } catch {}
  return groups;
}

function resetCalendarColumns() {
  columnRequest++;
  clearTimeout(personalColumns?.timer);
  personalColumns = undefined;
  columnLoadError = false;
  showColumnEditor();
  applyCalendarColumns();
}

function applyCalendarColumns() {
  const family = currentList==="family";
  colourMode.textContent = family ? "People" : "Categories";
  const next = family ? members.map(person=>({
    name:person.name || (person.id===userId ? "Me" : person.letter),
    keys:person.colorId ? [person.colorId] : [], person
  })) : (personalColumns?.groups || []).filter(group=>group.keys.length);
  colourMode.hidden = !next.length || currentList==="day";
  if (JSON.stringify(calendarColumns) === JSON.stringify(next)) return;
  calendarColumns = structuredClone(next);
  if (colourView && scheduleVisible() && !settingsOpen) {
    if (!next.length) setScheduleMode(true);
    renderSchedule();
  }
}

async function loadCalendarColumns() {
  const request = ++columnRequest;
  try {
    const data = await rpc("calendar_categories");
    if (request!==columnRequest || !userId) return;
    columnLoadError = false;
    const editing = personalColumns;
    const saved = data.personal ?? null;
    if (!editing || (!editing.saving && !editing.timer && !editing.error &&
        JSON.stringify(editing.saved)!==JSON.stringify(saved))) {
      personalColumns = {saved,groups:structuredClone(saved || [])};
    }
    const personal = personalColumns;
    if (personal.saved===null && !personal.groups.length && !personal.saving && !personal.error) {
      personal.groups = legacyColumns();
      if (personal.groups.length) saveCalendarColumns(personal);
    }
    applyCalendarColumns();
    if (editing && editing===personalColumns) {
      updateColumnStatus();
    } else showColumnEditor();
  } catch {
    if (request!==columnRequest) return;
    columnLoadError = true;
    updateColumnStatus();
  }
}

function updateColumnStatus() {
  const set = personalColumns;
  columnError.textContent = set?.error || set?.warning || (columnLoadError ? "Couldn’t refresh categories." : "");
  columnError.hidden = !columnError.textContent;
  retryColumns.hidden = !set?.error && !columnLoadError;
  document.getElementById("column-note").textContent = !set ? (columnLoadError ? "" : "Loading categories…") : set.error ? "" :
    set.saving || set.timer ? "Saving…" :
    "Synced across your devices.";
}

function showColumnEditor() {
  addColumn.hidden = !personalColumns;
  renderColumnOptions();
  updateColumnStatus();
}

function saveCalendarColumns(set, delay = 0) {
  if (set!==personalColumns) return;
  set.warning = "";
  clearTimeout(set.timer);
  set.timer = null;
  applyCalendarColumns();
  if (delay) set.timer = setTimeout(()=>saveCalendarColumns(set),delay);
  else if (!set.saving && !set.error) persistColumns(set);
  updateColumnStatus();
}

async function persistColumns(set) {
  if (set!==personalColumns) return;
  set.saving = true;
  try {
    while (set===personalColumns) {
      const payload = structuredClone(set.groups.filter(group=>group.keys.length));
      if (JSON.stringify(payload)===JSON.stringify(set.saved)) break;
      await rpc("calendar_categories",{payload,expected:set.saved});
      if (set!==personalColumns) return;
      set.saved = payload;
      columnRequest++;
    }
  } catch (error) {
    if (set!==personalColumns) return;
    if (error instanceof RevisionConflict) {
      personalColumns = undefined;
      await loadCalendarColumns();
      const latest = personalColumns;
      if (latest) latest.warning = "Categories changed on another device. The latest settings are shown.";
    } else set.error = "Categories weren’t saved. Check your connection and retry.";
  } finally {
    set.saving = false;
    updateColumnStatus();
  }
}

retryColumns.onclick = () => {
  const set = personalColumns;
  if (!set?.error) return loadCalendarColumns();
  set.error = "";
  saveCalendarColumns(set);
};

function updateColumnSwatches(set) {
  addColumn.disabled = set.groups.length >= eventColours.size;
  set.groups.forEach((group,i)=>{
    const row = columnOptions.children[i];
    row.querySelector("input").placeholder = columnName({...group,name:""});
    row.querySelector("small").textContent = group.keys.map(key=>eventColours.get(key)[0]).join(", ") || "Choose one or more colours";
    for (const button of row.querySelectorAll(".event-colours button")) {
      const owner = set.groups.find(g=>g.keys.includes(button.value));
      button.setAttribute("aria-pressed",String(owner===group));
      button.classList.toggle("used-elsewhere",Boolean(owner && owner!==group));
    }
  });
}

function renderColumnOptions() {
  columnOptions.replaceChildren();
  const set = personalColumns;
  if (!set) return;
  set.groups.forEach((group,index)=>{
    const row = document.createElement("section");
    const header = document.createElement("div");
    header.className = "row";
    const name = document.createElement("input");
    name.type = "text";
    name.maxLength = 40;
    name.value = group.name;
    name.setAttribute("aria-label","Column "+(index+1)+" name");
    name.oninput = () => {
      group.name = name.value;
      saveCalendarColumns(set,400);
    };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "quiet-button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label","Remove column "+(index+1));
    remove.onclick = () => {
      set.groups.splice(index,1);
      saveCalendarColumns(set);
      showColumnEditor();
    };
    name.onchange = () => { if (set.timer) saveCalendarColumns(set); };
    header.append(name,remove);
    const palette = document.createElement("div");
    palette.className = "event-colours";
    const choices = document.createElement("div");
    choices.setAttribute("role","group");
    choices.setAttribute("aria-label","Column "+(index+1)+" colours");
    for (const key of eventColours.keys()) {
      const button = eventSwatch(key);
      button.onclick = () => {
        const selected = group.keys.includes(key);
        for (const other of set.groups) other.keys = other.keys.filter(k=>k!==key);
        if (!selected) group.keys.push(key);
        updateColumnSwatches(set);
        saveCalendarColumns(set);
      };
      choices.append(button);
    }
    palette.append(choices);
    row.append(header,palette,document.createElement("small"));
    columnOptions.append(row);
  });
  updateColumnSwatches(set);
}
addColumn.onclick = () => {
  const set = personalColumns;
  if (!set) return;
  set.groups.push({name:"",keys:[]});
  showColumnEditor();
  columnOptions.lastElementChild.scrollIntoView?.({block:"nearest"});
};

function alertEditor(host) {
  const mode = document.createElement("select");
  const label = document.createElement("label");
  label.append("Alerts",mode);
  const rows = document.createElement("div");
  const add = document.createElement("button");
  add.type = "button";
  add.textContent = "+ Add alert";
  const note = document.createElement("small");
  host.append(label,rows,add,note);
  let google;
  function refresh() {
    add.hidden = rows.hidden = mode.value !== "custom";
    note.hidden = mode.value !== "custom";
    add.disabled = rows.childElementCount >= 5;
    for (const input of rows.querySelectorAll("input")) input.disabled = rows.hidden;
  }
  function append(minutes=10,method="popup") {
    const row = document.createElement("div");
    row.className = "alert-row" + (google ? "" : " local");
    const time = document.createElement("input");
    time.type="number";
    time.min="0";
    time.max="40320";
    time.required=true;
    time.value=minutes;
    time.setAttribute("aria-label","Minutes before event");
    const type = document.createElement("select");
    type.add(new Option("Notify","popup"));
    type.add(new Option("Email","email"));
    type.value=method;
    type.setAttribute("aria-label","Alert method");
    const remove=document.createElement("button");
    remove.type="button";
    remove.textContent="×";
    remove.setAttribute("aria-label","Remove alert");
    remove.onclick=()=>{
      row.remove();
      if (!rows.childElementCount) mode.value="none";
      refresh();
    };
    row.append(time);
    if (google) row.append(type);
    row.append(remove);
    rows.append(row);
    refresh();
  }
  add.onclick=()=>append();
  mode.onchange=()=>{
    if (mode.value==="custom" && !rows.childElementCount) append();
    refresh();
  };
  return {
    reset(external, reminders) {
      google=external;
      rows.replaceChildren();
      mode.replaceChildren(new Option("None","none"), new Option("Custom","custom"));
      if (google) mode.add(new Option("Calendar default","default"),0);
      mode.value=google && (!reminders || reminders.useDefault) ? "default" : reminders?.overrides?.length ? "custom" : "none";
      for (const r of reminders?.overrides || []) append(r.minutes,r.method);
      note.textContent="Minutes before start (0 = at start). " + (google ?
        "Sent by the connected Google account." : "Uses task reminders on each member’s device.");
      refresh();
    },
    get value() {
      if (mode.value==="default") return {useDefault:true};
      return {useDefault:false,overrides:mode.value==="none" ? [] : [...rows.children].map(row=>({
        method:row.querySelector("select")?.value || "popup",minutes:Number(row.querySelector("input").value)
      }))};
    }
  };
}
const blockAlerts = alertEditor(document.getElementById("block-alerts"));

// Browser focus scrolling can leave controls underneath the sticky action bar.
for (const dialog of [taskDialog,blockDialog,document.getElementById("google-detail")]) {
  dialog.addEventListener("focusin",event=>{
    const input=event.target;
    if (!input.matches("select,input,button") || input.closest("footer,header")) return;
    requestAnimationFrame(()=>{
      if (!dialog.open || document.activeElement!==input) return;
      const footer = dialog.querySelector("footer");
      if (!footer) return;
      const bottom=footer.getBoundingClientRect().top;
      const overlap=input.getBoundingClientRect().bottom+8-bottom;
      if (overlap>0) dialog.scrollTop+=overlap;
    });
  });
}

function readBlocks(entries) {
  if (!Array.isArray(entries)) throw Error("Invalid calendar");
  const ids = new Set();
  return entries.map(item => {
    const { id, title, start, end, from, to, repeat, every, weekdays, taskId } = item;
    const spanDays = item.spanDays ?? 0;
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id) || typeof title !== "string" ||
        !title.trim() || title.length > 200 || !validDate(start) || !validDate(end) || end < start ||
        !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 1440 ||
        !Number.isInteger(spanDays) || spanDays < 0 || spanDays > daysBetween(start,"9999-12-31") ||
        from >= 1440 || to < 0 || (!spanDays && from >= to) ||
        (item.allDay && (from !== 0 || to !== 1440)) || from % 5 || to % 5 || !["", "day", "week", "month", "year"].includes(repeat) ||
        !Number.isInteger(every) || every < 1 || every > 365 ||
        (taskId != null && (!Number.isSafeInteger(taskId) || taskId < 1)) ||
        (repeat === "week" && (!Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7 ||
          weekdays.some(n => !Number.isInteger(n) || n < 0 || n > 6)))) throw Error("Invalid time block");
    ids.add(id);
    return { id, title, start, end, from, to, repeat, every,
      spanDays: spanDays || undefined, allDay: item.allDay === true || undefined,
      location: typeof item.location==="string" ? item.location.slice(0,1024) : undefined,
      alerts: Array.isArray(item.alerts) ? item.alerts.filter(n=>Number.isInteger(n) && n>=0 && n<=40320).slice(0,5) : undefined,
      except: Array.isArray(item.except) ? item.except.filter(validDate) : undefined,
      colorId: eventColours.has(item.colorId) ? item.colorId : undefined,
      weekdays: repeat === "week" ? weekdays : [], taskId: taskId || undefined };
  });
}

function occursOn(block, key) {
  if (block.except?.includes(key) || key < block.start || key > block.end) return false;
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

function blocksOn(key, source = board) {
  const segments = [];
  for (const block of source.blocks || []) {
    const span = block.spanDays || 0;
    const age = daysBetween(block.start,key);
    if (age < 0 || daysBetween(block.end,key) > span) continue;
    // Keep the original occurrence date even when opening a continuation.
    const first = block.repeat ? Math.max(0,daysBetween(block.end,key)) : age;
    for (let offset=first; offset<=Math.min(span,age); offset++) {
      const occurrence = shiftDate(key,-offset);
      if (!occursOn(block,occurrence)) continue;
      const from = offset ? 0 : block.from;
      const to = offset===span ? block.to : 1440;
      if (from<to) segments.push({...block,from,to,original:block,occurrence});
    }
  }
  return segments.sort((a,b)=>Number(!!b.allDay)-Number(!!a.allDay) || a.from-b.from);
}

function blockName(block, source = board) {
  return (block.taskId && source.tasks.find(task => task.id === block.taskId)?.title) || block.title;
}

function blockRow(block, showRange) {
  const button = document.createElement("button");
  button.className = "block-row";
  button.type = "button";
  button.textContent = blockName(block);
  button.style.borderColor = eventColour(block);
  const meta = document.createElement("small");
  const original = block.original || block;
  const first = block.occurrence || firstOccurrence(original);
  const last = shiftDate(first,original.spanDays || 0);
  const parts = [original.allDay ? "All day" : clockTime(original.from) + "–" + clockTime(original.to)];
  if (original.spanDays) {
    parts[0] = original.allDay ? "All day · " + shortDay.format(asDay(first)) + " – " + shortDay.format(asDay(last)) :
      shortDay.format(asDay(first)) + " " + clockTime(original.from) + " – " + shortDay.format(asDay(last)) + " " + clockTime(original.to);
  }
  if (block.location) parts.push(block.location);
  if (showRange) {
    if (block.repeat) {
      parts.push("Every " + (block.every === 1 ? block.repeat : block.every + " " + block.repeat + "s"));
      if (block.repeat === "week") parts.push(block.weekdays.map(i => weekdayLabels[i]).join(", "));
    }
    if (block.repeat) parts.push("Until " + block.end);
    else if (!block.spanDays) parts.push(block.start);
  }
  meta.textContent = parts.join(" · ");
  button.append(meta);
  button.onclick = () => openBlock(original,first);
  return button;
}

// The list uses a separate request from the full calendar. Never fetch
// events to decide whether to show the Personal category.
let personalTarget;
let upcoming;

function closeBlockList(animate = false) {
  upcoming?.controller.abort();
  upcoming = undefined;
  setPanel(blockList, blockFold, false, animate);
  blockList.replaceChildren();
}

function resetBlockCategory() {
  closeBlockList();
  personalTarget = undefined;
  calendarGroup.hidden = true;
}

function checkPersonalTarget() {
  if (personalTarget) return;
  const check = personalTarget = {};
  googleRequest("target").then(result => {
    if (personalTarget !== check) return;
    check.connected = Boolean(result.destination);
    calendarGroup.hidden = !check.connected;
  }).catch(() => {
    if (personalTarget === check) personalTarget = undefined;
  });
}

function upcomingEvent(item) {
  const allDay = validDate(item.start);
  const start = allDay ? asDay(item.start) : new Date(item.start);
  const end = allDay ? asDay(shiftDate(item.end,-1)) : new Date(item.end);
  const date = dayKey(start);
  const last = dayKey(end);
  if (allDay ? item.end <= dayKey(new Date()) : end <= new Date()) return null;
  const minutes = d => d.getHours()*60 + d.getMinutes();
  const from = minutes(start), to = minutes(end);
  const dates = shortDay.format(start) + (date === last ? "" : " – " + shortDay.format(end));
  const when = allDay ? dates + " · All day" : date === last ?
    dates + " · " + googleTimeLabel(start,end,from,to) :
    shortDay.format(start) + " " + clockTime(from) + " – " + shortDay.format(end) + " " + clockTime(to);
  return { ...item, date, allDay, from, to, when, order:date + (allDay ? "" : clockTime(from)) };
}

async function loadUpcoming(state) {
  const first = dayKey(new Date());
  const midnight = day => new Date(day + "T00:00:00").toISOString();
  try {
    const data = await googleRequest("events", {
      family:currentList === "family" ? familyId : null,
      start:midnight(first), end:midnight(shiftDate(first,30))
    }, state.controller.signal);
    if (upcoming !== state) return;
    if (currentList === "personal" && !data.destination) {
      resetBlockCategory();
      personalTarget = {connected:false};
      return;
    }
    state.events = (data.events || []).map(upcomingEvent).filter(Boolean)
      .sort((a,b) => a.order.localeCompare(b.order));
    state.message = data.partial ? "Google Calendar unavailable. Check Settings." :
      data.destination ? (state.events.length ? "Google Calendar · Next 30 days" : "No Google events in the next 30 days.") : "";
  } catch {
    if (upcoming !== state) return;
    state.message = "Couldn’t load Google events. Reopen Calendar to retry.";
  }
  filterTasks();
  // Reveal the first result only when the user is still at the expanded header.
  const rect = blockFold.getBoundingClientRect();
  const firstItem = blockList.querySelector(".block-row");
  if (firstItem && rect.top > 0 && rect.bottom < innerHeight && firstItem.getBoundingClientRect().bottom > innerHeight &&
      !search.value && !settingsOpen && !document.querySelector("dialog[open]")) {
    firstItem.scrollIntoView?.({block:"nearest", behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
  }
}

function renderBlockCategory(query) {
  if (!board || !calendar.hidden || currentList === "day") return 0;
  if (currentList === "personal") checkPersonalTarget();
  calendarGroup.hidden = currentList !== "family" && !personalTarget?.connected;
  if (calendarGroup.hidden || !upcoming) return 0;
  const words = query.split(/\s+/);
  const matches = text => {
    const title = normalize("Calendar " + text);
    return words.every(word => title.includes(word));
  };
  const blocks = (board.blocks || []).filter(block => matches(blockName(block)));
  blocks.sort((a,b) => a.start.localeCompare(b.start) || a.from - b.from);
  const events = upcoming.events.filter(event => matches(event.title + " " + event.when));
  const limit = query || upcoming.more ? events.length : 5;
  blockList.replaceChildren();
  if (upcoming.message && (!query || events.length)) {
    const note = document.createElement("p");
    note.className = "calendar-note";
    note.textContent = upcoming.message;
    blockList.append(note);
  }
  for (const event of events.slice(0,limit)) {
    const row = googleRow(event);
    row.className = "block-row google-event";
    const meta = document.createElement("small");
    meta.textContent = event.when;
    row.append(meta);
    blockList.append(row);
  }
  if (!query && events.length > 5) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "quiet-button";
    more.textContent = upcoming.more ? "Show fewer" : "Show " + (events.length - 5) + " more";
    more.onclick = () => {
      upcoming.more = !upcoming.more;
      renderBlockCategory("");
    };
    blockList.append(more);
  }
  blockList.append(...blocks.map(block => blockRow(block,true)));
  return blocks.length + events.length;
}

blockFold.onclick = () => {
  if (upcoming) {
    closeBlockList(true);
    if (search.value) filterTasks();
    return;
  }
  upcoming = {controller:new AbortController(), events:[], message:"Loading calendar…"};
  filterTasks();
  setPanel(blockList,blockFold,true,true);
  loadUpcoming(upcoming);
};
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
  resetBlockCategory();
  document.querySelector("#schedule-head").replaceChildren();
  compactLabels?.disconnect();
  document.querySelector("#schedule-body").replaceChildren();
}

function setScheduleMode(mode) {
  cancelCalendarHold();
  const wasOpen = scheduleVisible();
  const active = Boolean(mode);
  colourView = mode==="colours" && !colourMode.hidden;
  colourMode.setAttribute("aria-pressed",String(colourView));
  document.querySelector("#calendar-modes").hidden = currentList === "day";
  schedule.hidden = !active;
  document.querySelector("#month-view").hidden = active;
  scheduleMode.textContent = dayLayout.matches ? "Day" : "Week";
  scheduleMode.setAttribute("aria-pressed", String(active && !colourView));
  monthMode.setAttribute("aria-pressed", String(!active));
  add.setAttribute("aria-label", active ? "Add time block" : "New task");
  add.title = active ? "Add time block" : "New task";
  if (active && !wasOpen) scrollToMinute = 7 * 60;
}

monthMode.onclick = () => showCalendar(true);
scheduleMode.onclick = () => { if (!scheduleVisible() || colourView) showCalendar(true, true); };
colourMode.onclick = () => { if (!colourView) showCalendar(true, "colours"); };
dayLayout.addEventListener?.("change", () => {
  scheduleMode.textContent = dayLayout.matches ? "Day" : "Week";
  if (scheduleVisible()) renderSchedule();
});
document.querySelector("#schedule-prev").onclick = () => selectDay(shiftDate(selectedDay, colourView || dayLayout.matches ? -1 : -7));
document.querySelector("#schedule-next").onclick = () => selectDay(shiftDate(selectedDay, colourView || dayLayout.matches ? 1 : 7));
document.querySelector("#schedule-today").onclick = () => {
  scrollToMinute = Math.max(0, new Date().getHours() * 60 - 60);
  selectDay(dayKey(new Date()));
};

// Overlapping entries share the available column, including simultaneous reminders.
function assignLanes(entries) {
  const minimum = compactSchedule ? 30 : 10;
  entries.sort((a,b) => a.from - b.from || b.to - a.to);
  let group = [], ends = [];
  function finish() {
    for (const entry of group) {
      entry.lanes = ends.length;
      entry.group = group;
    }
    group = [];
    ends = [];
  }
  for (const entry of entries) {
    const start = Math.min(entry.from, 1440 - minimum);
    if (ends.every(end => end <= start)) finish();
    const free = ends.findIndex(end => end <= start);
    entry.lane = free < 0 ? ends.length : free;
    ends[entry.lane] = Math.max(entry.to, start + minimum);
    group.push(entry);
  }
  finish();
}

function openEntry(entry, key) {
  if (entry.external) googleDetail(entry.external);
  else if (entry.block) openBlock(entry.block.original, entry.block.occurrence);
  else openTaskDialog({ task: entry.task });
}

// Narrow, overlapping appointments share a chooser so a tap on either
// still lets you reach its neighbour without changing the calendar scale.
function chooseEntry(entries, key) {
  const dialog = document.querySelector("#overlap-dialog");
  const choices = dialog.querySelector("section");
  choices.replaceChildren();
  for (const entry of entries) {
    const row = document.createElement("button");
    row.className = "block-row";
    row.style.borderColor = eventColour(entry.external || entry.block || entry.task);
    row.textContent = entry.block ? blockName(entry.block) : (entry.external || entry.task).title;
    const time = document.createElement("small");
    time.textContent = entry.external?.timeLabel || clockTime(entry.from) + (entry.task ? "" : "–" + clockTime(entry.to));
    row.append(time);
    row.onclick = () => {
      dialog.close();
      openEntry(entry, key);
    };
    choices.append(row);
  }
  dialog.showModal();
}

function scheduleItems(key) {
  const tasks = board.tasks.filter(task=>{
    if (!task.dueBy || task.done || !matchesFilters(task) || pausedChore(board,task,key)) return false;
    const day = task.remind && task.early ? shiftDate(task.dueBy,-1) : task.dueBy;
    return day===key || task.dueBy===key;
  });
  return {key,blocks:blocksOn(key),events:googleOn(key),tasks};
}

function eventAssignee(event,source) {
  const linked = event.taskId && source.tasks.find(task=>task.id===event.taskId);
  return linked?.assignee || (event.colorId && members.find(p=>p.colorId===event.colorId)?.id);
}

function colourColumns(key) {
  const items = scheduleItems(key);
  const groups = calendarColumns.map(group=>({
    key, label:columnName(group), keys:group.keys, person:group.person, blocks:[], events:[], tasks:[]
  }));
  const byColour = new Map();
  for (const group of groups) for (const id of group.keys) byColour.set(id,group);
  const people = currentList==="family";
  const byPerson = new Map(groups.map(group=>[group.person?.id,group]));
  const other = {key,label:people ? "Unassigned" : "Other",keys:[],blocks:[],events:[],tasks:[]};
  other.defaultKey = [...eventColours.keys()].find(id=>!byColour.has(id));
  for (const type of ["blocks","events","tasks"]) {
    for (const item of items[type]) {
      const group = (people ? byPerson.get(type==="tasks" ? item.assignee : eventAssignee(item,board))
        : byColour.get(item.colorId || "")) || other;
      group[type].push(item);
    }
  }
  if (other.blocks.length || other.events.length || other.tasks.length) groups.push(other);
  return groups;
}

// Keep the labels aligned when columns overflow on a narrow phone.
const scheduleHead = document.getElementById("schedule-head");
for (const [source,target] of [[scheduleScroll,scheduleHead],[scheduleHead,scheduleScroll]]) {
  source.addEventListener("scroll",()=>{
    if (colourView && target.scrollLeft!==source.scrollLeft) target.scrollLeft = source.scrollLeft;
  });
}

const compactDate = new Intl.DateTimeFormat("en-GB",{ weekday:"short",day:"numeric",month:"short",year:"numeric" });
function renderSchedule() {
  cancelCalendarHold();
  const head = document.querySelector("#schedule-head");
  const body = document.querySelector("#schedule-body");
  const count = colourView || dayLayout.matches ? 1 : 7;
  const first = count === 1 ? selectedDay : shiftDate(selectedDay, -weekday(selectedDay));
  const last = shiftDate(first, count - 1);
  googleRange(first,shiftDate(first,count));
  document.querySelector("#schedule-label").textContent = count === 1 ?
    (dayLayout.matches ? compactDate : fullDay).format(asDay(first)) : shortDay.format(asDay(first)) + " – " + shortDay.format(asDay(last)) + " " + last.slice(0,4);
  const columns = colourView ? colourColumns(first) :
    Array.from({length:count},(_,i)=>scheduleItems(shiftDate(first,i)));
  const oldScroll = scheduleScroll.scrollTop;
  const oldLeft = colourView ? scheduleScroll.scrollLeft : 0;
  schedule.classList.toggle("single", count===1 && !colourView);
  schedule.classList.toggle("by-colour",colourView);
  schedule.style.setProperty("--columns", columns.length);
  head.replaceChildren(document.createElement("div"));
  const scale = document.createElement("div");
  scale.className = "hour-scale";
  for (let h = 0; h < 24; h++) {
    const label = document.createElement("span");
    label.textContent = padTime(h) + ":00";
    scale.append(label);
  }
  compactLabels?.disconnect();
  body.replaceChildren(scale);
  const today = dayKey(new Date());
  for (const {key,label,keys,person,defaultKey,blocks,events,tasks} of columns) {
    const create = minute => {
      if (person && !person.colorId) {
        notice.textContent = "The family head can choose a calendar colour for "+label+" in Settings → Family.";
        return;
      }
      openBlock(null,key,minute,keys?.[0] ?? defaultKey);
    };
    const heading = document.createElement("div");
    const day = document.createElement("button");
    day.type = "button";
    if (colourView) {
      day.className = "colour-heading";
      day.title = label;
      day.textContent = label===person?.letter ? "" : label;
      if (person) day.prepend(memberIcon(person));
      const strip = document.createElement("span");
      for (const id of keys) {
        const part = document.createElement("i");
        part.style.background = eventColours.get(id)[1];
        strip.append(part);
      }
      day.append(strip);
    } else {
      day.textContent = weekdayLabels[weekday(key)] + " " + Number(key.slice(-2));
      if (today === key) day.setAttribute("aria-current", "date");
    }
    day.setAttribute("aria-label", "Add block " + (label ? "in "+label+" " : "") + "on " + fullDay.format(asDay(key)));
    day.onclick = () => create(540);
    heading.append(day);
    head.append(heading);
    const column = document.createElement("div");
    column.className = "schedule-column";
    column.dataset.date = key;
    if (label) {
      column.setAttribute("role","group");
      column.setAttribute("aria-label",label);
    }
    column.onclick = event => {
      if (event.target !== column) return;
      const rect = column.getBoundingClientRect();
      const minute = Math.floor((event.clientY - rect.top) / rect.height * 288) * 5;
      create(Math.min(1435, Math.max(0, minute)));
    };
    const entries = [];
    for (const block of blocks) {
      if (!block.allDay) {
        entries.push({from:block.from,to:block.to,block});
        continue;
      }
      const line = document.createElement("button");
      line.className = "all-day";
      line.textContent = line.title = blockName(block);
      line.style.borderColor = eventColour(block);
      line.onclick = () => openBlock(block.original,block.occurrence);
      enableCalendarDrag(line,{block},key,column);
      heading.append(line);
    }
    for (const event of events) {
      if (event.allDay) {
        const line = googleRow(event);
        enableCalendarDrag(line,{external:event},key,column);
        heading.append(line);
      }
      else entries.push({from:event.from,to:event.to,external:event});
    }
    for (const task of tasks) {
      if (task.remind && (!task.early || task.dueBy!==key)) {
        const [h,m] = task.remind.split(":").map(Number);
        entries.push({ from: h * 60 + m, to: h * 60 + m, task });
      } else if (task.dueBy === key) {
        const line = document.createElement("button");
        line.className = "all-day";
        line.textContent = line.title = task.title;
        line.style.borderColor = members.find(p=>p.id===task.assignee)?.colour || "";
        line.onclick = () => openTaskDialog({ task });
        heading.append(line);
      }
    }
    assignLanes(entries);
    for (const entry of entries) {
      const { from, to, lane, lanes, block, task, external } = entry;
      const button = document.createElement("button");
      button.className = task ? "reminder-line" : "time-block";
      if (external) button.classList.add("google-block");
      if (task) button.style.borderColor = members.find(p=>p.id===task.assignee)?.colour || "";
      if (external || block) button.style.setProperty("--event-colour",eventColour(external || block));
      const title = block ? blockName(block) : (external || task).title;
      const time = external?.timeLabel || clockTime(from) + (task ? "" : "–" + clockTime(to));
      button.title = time + " " + title;
      button.setAttribute("aria-label", button.title);
      if (compactSchedule) compactLabel(button,title,time,task);
      else {
        button.textContent = task ? time + ' ' + title : title;
        if (to - from >= 20) {
          const small = document.createElement("small");
          small.textContent = time;
          button.append(small);
        }
      }
      button.style.top = "min(" + from / 14.4 + "%, 100% - var(--event-min))";
      button.style.height = (to - from) / 14.4 + "%";
      button.style.left = lane * 100 / lanes + "%";
      button.style.width = 100 / lanes + "%";
      button.onclick = () => {
        if (lanes > 1 && button.offsetWidth && button.offsetWidth < 68) chooseEntry(entry.group, key);
        else openEntry(entry, key);
      };
      if (!task) enableCalendarDrag(button,entry,key,column);
      column.append(button);
    }
    body.append(column);
  }
  head.scrollLeft = scheduleScroll.scrollLeft = oldLeft;
  scheduleScroll.scrollTop = scrollToMinute == null ? oldScroll : scrollToMinute * scheduleScroll.scrollHeight / 1440;
  scrollToMinute = undefined;
}

const blockField = name => document.getElementById("block-" + name);
const blockTask = blockField("task");
const blockTitle = blockField("title");
const blockStart = blockField("start");
const blockEnd = blockField("end"); // Last recurrence start, separate from the event's own end.
const blockFinish = blockField("finish");
const blockRange = eventRange(blockStart,blockFinish);
const blockAllDay = blockField("all-day");
const blockRepeat = blockField("repeat");
const blockEvery = blockField("every");
const blockDays = blockField("days");
const blockError = blockField("error");
let editingBlock, occurrenceDate, blockListScope, blockDrop;

function commitCalendarDrop({block,external},range) {
  if (external) return dropGoogleEvent(external,range);
  const original = block.original;
  if (original.repeat) {
    openBlock(original,block.occurrence,540,"",currentList,range);
    return;
  }
  return save((tasks,categories,changed,next)=>{
    const item = next.blocks?.find(b=>b.id===original.id);
    requireUnchanged(item && JSON.stringify(item)===JSON.stringify(original));
    item.start = item.end = range.start;
    item.spanDays = daysBetween(range.start,range.finish);
    item.from = range.from;
    item.to = range.to;
  });
}
const blockScope = blockField("scope");
blockScope.onchange = () => {
  const one = blockScope.value==="one";
  blockStart.value = blockScope.value==="all" ? editingBlock.start : occurrenceDate;
  if (blockDrop) {
    blockStart.value = shiftDate(blockStart.value,daysBetween(occurrenceDate,blockDrop.start));
    startClock.value = blockDrop.from;
    endClock.value = blockDrop.to;
  }
  const span = blockDrop ? daysBetween(blockDrop.start,blockDrop.finish) : editingBlock.spanDays || 0;
  blockFinish.value = shiftDate(blockStart.value,span);
  blockRange.sync();
  blockRepeat.value = one ? "" : editingBlock.repeat;
  blockEnd.value = editingBlock.end;
  blockEvery.value = editingBlock.every;
  const offset = blockDrop ? daysBetween(occurrenceDate,blockDrop.start) : 0;
  selectWeekdays(editingBlock.weekdays.map(day=>((day+offset)%7+7)%7));
  blockRepeat.closest("label").hidden = one;
  updateBlockFields();
};

// The same two selectors are used for every timed event. Keep an existing
// Google minute outside the five-minute grid until a different event opens.
function clockFields(prefix, end) {
  const row = document.getElementById(prefix);
  const fields = document.createElement("div");
  function selector(unit) {
    const select = document.createElement("select");
    select.id = prefix + "-" + unit;
    select.setAttribute("aria-label", (end ? "End " : "Start ") + unit);
    return select;
  }
  const hour = selector("hour");
  const minute = selector("minute");
  fields.append(hour, " : ", minute);
  row.append(end ? "To" : "From", fields);
  for (let h = 0; h <= (end ? 24 : 23); h++) hour.add(new Option(padTime(h), h));
  for (let m = 0; m < 60; m += 5) minute.add(new Option(padTime(m), m));
  function update() {
    hour.disabled = row.hidden;
    minute.disabled = row.hidden || hour.value === "24";
    if (hour.value === "24") minute.value = "0";
  }
  hour.addEventListener("change", update);
  return {
    hour, minute,
    show(visible) {
      row.hidden = !visible;
      update();
    },
    get value() { return Number(hour.value) * 60 + Number(minute.value); },
    set value(value) {
      const m = value % 60;
      minute.querySelector("[data-original]")?.remove();
      if (m % 5) {
        const original = new Option(padTime(m), m);
        original.dataset.original = "";
        minute.add(original, Math.ceil(m / 5));
      }
      hour.value = Math.floor(value / 60);
      minute.value = m;
      update();
    }
  };
}

function eventClocks(prefix, sameDay) {
  const from = clockFields(prefix + "from", false);
  const to = clockFields(prefix + "to", true);
  from.hour.onchange = from.minute.onchange = () => {
    if (sameDay() && to.value <= from.value) to.value = Math.min(1440, from.value + 60);
  };
  return {from, to};
}
const {from:startClock, to:endClock} = eventClocks("", () => blockStart.value===blockFinish.value);
blockAllDay.onchange = () => {
  startClock.show(!blockAllDay.checked);
  endClock.show(!blockAllDay.checked);
};

function weekdayButtons(host) {
  for (const label of weekdayLabels) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.onclick = () => button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
    host.append(button);
  }
}
weekdayButtons(blockDays);

function selectWeekdays(days) {
  [...blockDays.children].forEach((button,i) => button.setAttribute("aria-pressed", String(days.includes(i))));
}

function updateBlockFields() {
  blockTitle.disabled = blockTitle.closest("label").hidden = Boolean(blockTask.value);
  const repeat = blockRepeat.value;
  blockDays.hidden = repeat !== "week";
  blockField("interval").hidden = blockEvery.disabled = !repeat;
  blockField("until").hidden = blockEnd.disabled = !repeat;
  blockEnd.required = Boolean(repeat);
  blockEnd.min = blockStart.value;
  blockField("unit").textContent = repeat + (blockEvery.value === "1" ? "" : "s");
  document.querySelector("#series-note").hidden = !repeat;
}
blockEvery.oninput = updateBlockFields;
blockTask.onchange = ()=>{
  updateBlockFields();
  if (blockListScope!=="family" || !blockTask.value) return;
  const task = sourceBoard("family").tasks.find(t=>t.id===Number(blockTask.value));
  const person = members.find(p=>p.id===task?.assignee);
  if (person) blockColour.select(person.colorId);
};
blockRepeat.onchange = () => {
  updateBlockFields();
  if (blockRepeat.value) blockEnd.scrollIntoView?.({block:"nearest"});
};
blockStart.onchange = () => {
  blockRange.move();
  if (validDate(blockStart.value)) {
    if (blockRepeat.value !== "week" || !editingBlock) selectWeekdays([weekday(blockStart.value)]);
    if (blockEnd.value < blockStart.value) blockEnd.value = "";
  }
  updateBlockFields();
};

function openBlock(block = null, date = calendar.hidden ? dayKey(new Date()) : selectedDay, minute = 540, colorId = "", scope = currentList, drop = null) {
  if (saving || loading || scope==="day" || !board) return;
  blockListScope = scope;
  const source = sourceBoard(scope);
  editingBlock = block;
  blockDrop = drop;
  occurrenceDate = date;
  blockScope.closest("label").hidden = !block?.repeat;
  // The Calendar category lists series. Dated views open the tapped occurrence.
  blockScope.value = block?.repeat && (!calendar.hidden || currentList==="day") ? "one" : "all";
  blockScope.options[0].disabled = blockScope.options[1].disabled = Boolean(block?.repeat && !occursOn(block,date));
  blockRepeat.closest("label").hidden = false;
  blockField("location").value = block?.location || "";
  blockColour.reset(block || {colorId},scope==="family");
  prepareEventForm(Boolean(block));
  if (block) blockAlerts.reset(false,{overrides:block.alerts?.map(minutes=>({minutes}))});
  blockField("heading").textContent = block ? "Edit time block" : blockCalendar.value ? "New Google event" : "New time block";
  blockField("delete").hidden = !block;
  blockError.textContent = "";
  blockTask.replaceChildren(new Option("Standalone activity", ""));
  for (const task of source.tasks) {
    if (!task.done || task.id === block?.taskId) blockTask.add(new Option(task.title, task.id));
  }
  blockTask.value = block?.taskId || "";
  if (blockTask.selectedIndex < 0) blockTask.selectedIndex = 0;
  blockTitle.value = block ? blockName(block,source) : "";
  blockStart.value = block?.start || date;
  blockFinish.value = shiftDate(blockStart.value,block?.spanDays || 0);
  blockRange.sync();
  blockAllDay.checked = Boolean(block?.allDay);
  blockAllDay.onchange();
  blockEnd.value = block?.repeat ? block.end : "";
  startClock.value = block?.allDay ? 540 : block?.from ?? minute;
  endClock.value = block?.allDay ? 600 : block?.to ?? Math.min(1440, minute + 60);
  blockRepeat.value = block?.repeat || "";
  blockEvery.value = block?.every || 1;
  selectWeekdays(block?.repeat === "week" ? block.weekdays : [weekday(blockStart.value)]);
  if (block?.repeat) blockScope.onchange();
  else updateBlockFields();
  blockDialog.showModal();
  blockDialog.scrollTop = 0;
}

async function changeBlock(value) {
  const original = editingBlock;
  const scope = blockScope.value;
  let savedId = original?.id;
  blockError.textContent = "";
  const ok = await save((tasks, categories, changed, next) => {
    const blocks = next.blocks ??= [];
    if (value?.taskId) requireUnchanged(tasks.some(task => task.id === value.taskId));
    function insert(item) {
      appendItem(blocks,item);
      savedId = blocks.at(-1).id;
    }
    if (!original) return insert(value);
    const index = blocks.findIndex(item => item.id === original.id);
    requireUnchanged(JSON.stringify(blocks[index]) === JSON.stringify(original));
    if (original.repeat && scope==="one") {
      requireUnchanged(occursOn(original,occurrenceDate));
      blocks[index].except = [...(original.except || []),occurrenceDate];
      if (value) insert(value);
    } else if (original.repeat && scope==="future" && occurrenceDate>firstOccurrence(original)) {
      blocks[index].end=shiftDate(occurrenceDate,-1);
      if (value) insert({...value,except:original.except?.filter(day=>day>=occurrenceDate)});
    } else if (value) blocks[index] = { id: original.id, ...value, except:value.repeat ? original.except : undefined };
    else blocks.splice(index, 1);
  }, undefined, undefined, undefined, blockListScope);
  if (!ok) {
    blockError.textContent = notice.textContent || "Couldn't save changes. Please try again.";
    return;
  }
  blockDialog.close();
  if (value && !calendar.hidden) {
    const visible = blocksOn(selectedDay).find(b=>b.id===savedId);
    if (scheduleVisible() && !value.allDay) scrollToMinute = Math.max(0, (visible?.from ?? value.from) - 45);
    selectDay(visible || occursOn(value, selectedDay) ? selectedDay : firstOccurrence(value));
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
    colorId: blockColour.value || undefined,
    location:blockField("location").value.trim() || undefined,
    alerts:blockAlerts.value.overrides?.map(r=>r.minutes),
    allDay:blockAllDay.checked, spanDays:daysBetween(blockStart.value,blockFinish.value),
    from:blockAllDay.checked ? 0 : startClock.value, to:blockAllDay.checked ? 1440 : endClock.value, start:blockStart.value,
    end: repeat ? blockEnd.value : blockStart.value, repeat,
    every: repeat ? Number(blockEvery.value) : 1,
    weekdays: [...blockDays.children].flatMap((b,i) => b.getAttribute("aria-pressed") === "true" ? [i] : [])
  };
  if (editingBlock && blockScope.value==="future" && value.start<occurrenceDate)
    blockError.textContent="The new series cannot start before the selected occurrence.";
  else if (!value.title) blockError.textContent = "Enter an activity name.";
  else if (value.spanDays<0 || (!value.spanDays && value.to <= value.from)) blockError.textContent = "Choose an end time after the start time.";
  else if (repeat === "week" && (!value.weekdays.length || firstOccurrence(value) > value.end))
    blockError.textContent = "Choose a weekday within the date range.";
  else if (editingBlock) changeBlock(value);
  else submitEvent(value);
};
blockField("delete").onclick = () => {
  if (!saving && editingBlock && confirm(editingBlock.repeat ? "Delete " + blockScope.selectedOptions[0].textContent.toLowerCase() + "?" : "Delete this time block?")) changeBlock(null);
};
blockField("close").onclick = blockField("cancel").onclick = () => { if (!saving) blockDialog.close(); };
blockDialog.oncancel = event => { if (saving) event.preventDefault(); };
