// Google credentials and sharing rules stay on the server. Keep just the
// visible date range in memory and discard it on account or list switches.
const googlePanel = document.getElementById("google-panel");
const googleStatus = document.getElementById("google-status");
const googleActions = document.getElementById("google-actions");
const googleMessage = document.getElementById("google-message");
const googleToggle = document.getElementById("google-toggle");
const googleReturn = new URLSearchParams(location.hash.startsWith("#google_state=") ? location.hash.slice(1) : "");
if (googleReturn.has("google_state")) history.replaceState(null, "", location.pathname);
let googlePeriod, googleTimer;
let googleDays = new Map();

async function googleRequest(action, options = {}, signal) {
  const { data: { session } } = await auth.getSession();
  if (!session || session.user.id !== userId) throw Error("Sign in again.");
  const timeout = AbortSignal.timeout(25000);
  signal?.throwIfAborted();
  const response = await fetch(project + "/functions/v1/google-calendar-callback", {
    method:"POST", headers:{ apikey:publicKey, Authorization:"Bearer " + session.access_token, "Content-Type":"application/json" },
    body:JSON.stringify({action,...options}), signal:signal && AbortSignal.any ? AbortSignal.any([signal,timeout]) : signal || timeout
  });
  const result = await response.json();
  if (userId !== session.user.id) throw Error("Account changed.");
  if (!response.ok) throw Error(result.error || "Could not load Google Calendar.");
  return result;
}

async function googleAction(work) {
  if (googleActions.inert) return;
  googleActions.inert = true;
  googleStatus.textContent = "Connecting…";
  try {
    await work();
  } catch (error) {
    googleStatus.textContent = error.message || "Try opening Google Calendar again.";
  } finally {
    googleActions.inert = false;
  }
}

async function connectGoogle() {
  const {state,url} = await googleRequest("start");
  sessionStorage.setItem("tree-google-request", JSON.stringify({state,userId}));
  location.assign(url);
}

async function finishGoogle() {
  if (!googleReturn.has("google_state")) return;
  const state = googleReturn.get("google_state");
  const code = googleReturn.get("google_code");
  googleReturn.delete("google_state");
  googleReturn.delete("google_code");
  openSettings();
  setPanel(googlePanel,googleToggle,true);
  await googleAction(async () => {
    const pending = JSON.parse(sessionStorage.getItem("tree-google-request") || "null");
    if (pending?.state !== state || pending.userId !== userId)
      throw Error("Please reconnect in the same browser and Tree Do account.");
    sessionStorage.removeItem("tree-google-request");
    if (code) await googleRequest("finish",{code,state});
    await googleSettings(code ? "Connected. Choose where to save events." : "Connection cancelled.");
  });
}

function googleButton(text,action,quiet=false) {
  const btn = document.createElement("button");
  btn.textContent = text;
  btn.type = "button";
  if (quiet) btn.className = "quiet-button";
  btn.onclick = () => googleAction(action);
  return btn;
}

async function googleSettings(message) {
  const result = await googleRequest("settings");
  googleActions.replaceChildren();
  if (!result.connected) {
    googleStatus.textContent = message || "Connect to view and create events on an existing Google calendar. Your family calendar is chosen by its owner.";
    googleActions.append(googleButton("Connect Google Calendar",connectGoogle));
    return;
  }
  let link = result.link;
  if (result.expired) {
    googleStatus.textContent = "Google Calendar couldn’t load. Try again or reconnect to reset sharing.";
    googleActions.append(googleButton("Reconnect", connectGoogle));
  } else {
    googleStatus.textContent = message || "Choose a calendar to view and add events. Only calendars you can edit are listed.";
    function picker(label,value) {
      const row = document.createElement("label");
      const name = document.createElement("span");
      name.textContent = label;
      const select = document.createElement("select");
      select.add(new Option("None",""));
      for (const c of result.calendars) select.add(new Option(c.name,c.id));
      select.value = value || "";
      if (select.selectedIndex < 0) select.selectedIndex = 0;
      const mark = () => name.style.borderColor = result.calendars.find(c=>c.id===select.value)?.colour || "var(--rule)";
      select.onchange = mark;
      mark();
      row.append(name,select);
      googleActions.append(row);
      return select;
    }
    const personal = picker("Personal",result.personal);
    const shared = result.owner ? picker("Family",result.shared) : null;
    const note = document.createElement("p");
    note.textContent = shared
      ? "Everyone in your family can see event titles and add events to the Family calendar. Private Google events appear as Busy."
      : "Only the family owner can choose the Family calendar.";
    googleActions.append(note,googleButton("Save calendars",async () => {
      if (shared?.value && shared.value === personal.value &&
        !confirm("Your Personal and Family calendars are the same. Family members can see non-private titles and add events. Continue?")) {
        googleStatus.textContent = "Changes not saved.";
        return;
      }
      const saved = await googleRequest("save",{link,personal:personal.value,
        ...(shared ? {shared:shared.value,family:result.family} : {})});
      link = saved.link;
      googleStatus.textContent = "Calendar settings saved.";
      reloadGoogle();
    }));
  }
  googleActions.append(googleButton("Disconnect",async () => {
    if (!confirm("Remove Google events from Tree Do for you and your family?")) {
      googleStatus.textContent = "Still connected.";
      return;
    }
    const {revoked} = await googleRequest("disconnect",{link});
    googleActions.replaceChildren();
    reloadGoogle();
    await googleSettings(revoked ? "Disconnected." : "Disconnected. Check app access in your Google account.");
  },true));
}

googleToggle.addEventListener("click", () => {
  if (googleToggle.getAttribute("aria-expanded") === "true") {
    googleActions.replaceChildren();
    googleAction(()=>googleSettings());
  }
});

function resetGoogle() {
  googlePeriod = undefined;
  googleDays.clear();
  clearTimeout(googleTimer);
  googleMessage.textContent = "";
}
function reloadGoogle() {
  resetGoogle();
  if (userId && board && !calendar.hidden) renderCalendar();
}

// Google all-day ends are exclusive civil dates. Timed events are instants:
// split them at local midnight, including across daylight saving changes.
function googleSegments(events, first, until) {
  const days = new Map();
  for (const event of events) {
    if (!event.start || !event.end) continue;
    const allDay = validDate(event.start);
    const start = new Date(event.start), end = new Date(event.end);
    if (!(end > start)) continue;
    const begin = allDay ? event.start : dayKey(start);
    const last = allDay ? shiftDate(event.end,-1) : dayKey(new Date(+end-1));
    for (let key = begin < first ? first : begin; key <= last && key < until; key = shiftDate(key,1)) {
      const from = allDay || key !== begin ? 0 : start.getHours()*60+start.getMinutes();
      const finish = allDay || dayKey(end) !== key ? 1440 : end.getHours()*60+end.getMinutes();
      const to = Math.max(from+1,finish);
      if (!days.has(key)) days.set(key,[]);
      days.get(key).push({from,to,allDay,colour:event.colour,
        title:(event.letter ? event.letter + " · " : "") + event.title});
    }
  }
  for (const items of days.values()) items.sort((a,b)=>a.from-b.from);
  return days;
}

function googleRange(first,until) {
  if (!userId || calendar.hidden || currentList === "day") return;
  const family = currentList === "family" ? familyId : null;
  const key = [userId,family,first,until].join("/");
  if (googlePeriod?.key === key) return;
  resetGoogle();
  const period = googlePeriod = {key};
  const midnight = day => new Date(day+"T00:00:00").toISOString();
  googleRequest("events",{family,start:midnight(first),end:midnight(until)}).then(result=>{
    if (googlePeriod !== period) return;
    period.destination = result.destination || null;
    if (result.destination) googleMessage.textContent = "Google Calendar · " + result.destination.name;
    googleDays = googleSegments(result.events || [],first,until);
    if (result.partial) googleMessage.textContent = "Some Google events are unavailable. Check Google Calendar in Settings.";
    if (googleDays.size) renderCalendar();
  }).catch(()=>{
    if (googlePeriod === period) googleMessage.textContent = "Google Calendar unavailable. Tree Do tasks are still here.";
  });
  googleTimer = setTimeout(()=>{
    if (!document.hidden && !settingsOpen) reloadGoogle();
    else googlePeriod = undefined;
  },120000);
}
document.addEventListener("visibilitychange",()=>{
  if (!document.hidden && !settingsOpen && !calendar.hidden) reloadGoogle();
});

function googleOn(key) { return googleDays.get(key) || []; }

function googleDetail(event) {
  const dialog = document.getElementById("google-detail");
  dialog.querySelector("h2").textContent = event.title;
  dialog.querySelector("p").textContent = "Google Calendar · " +
    (event.when || (event.allDay ? "All day" : clockTime(event.from) + "–" + clockTime(event.to)));
  dialog.showModal();
}
function googleRow(event) {
  const button = document.createElement("button");
  button.className = event.allDay ? "all-day" : "block-row";
  button.textContent = event.title;
  button.title = "Google Calendar · " + event.title;
  button.style.borderColor = event.colour || "var(--accent)";
  button.onclick = () => googleDetail(event);
  return button;
}

// Bind the form to the destination the user saw. The server resolves this
// opaque key again, so changing the selection never redirects a pending edit.
const blockCalendar = document.getElementById("block-calendar");
let eventForm;
function prepareEventForm(editing) {
  const family = currentList === "family" ? familyId : null;
  const form = eventForm = {family};
  const label = blockCalendar.closest("label");
  label.hidden = editing;
  blockCalendar.replaceChildren(new Option("Tree Do only",""));
  blockCalendar.onchange();
  blockField("save").disabled = false;
  if (editing) return;
  label.hidden = false;
  blockField("save").disabled = blockCalendar.disabled = true;
  blockCalendar.options[0].text = "Checking calendar…";
  const setTarget = destination => {
    if (eventForm !== form) return;
    blockField("save").disabled = blockCalendar.disabled = false;
    blockCalendar.options[0].text = "Tree Do only";
    if (destination) {
      blockCalendar.add(new Option("Google · " + destination.name,destination.key));
      blockCalendar.value = destination.key;
    }
    blockCalendar.onchange();
  };
  if (googlePeriod?.destination !== undefined) setTarget(googlePeriod.destination);
  else form.ready = googleRequest("target",{family}).then(data=>setTarget(data.destination)).catch(()=>{
    if (eventForm !== form) return;
    setTarget(null);
    blockError.textContent = "Google Calendar unavailable. Choose Tree Do only or reopen to retry.";
    blockCalendar.add(new Option("Choose calendar","pending"),0);
    blockCalendar.selectedIndex = 0;
  });
}

blockCalendar.onchange = () => {
  const google = Boolean(blockCalendar.value);
  document.getElementById("block-heading").textContent = google ? "New Google event" : "New time block";
  document.getElementById("block-save").textContent = google ? "Add event" : "Save";
  document.getElementById("series-note").textContent = google ?
    "The series includes the end date. Manage changes in Google Calendar." :
    "Changes apply to the whole series, including its end date.";
  blockError.textContent = "";
};

async function submitEvent(value) {
  const form = eventForm;
  if (form.ready) await form.ready;
  if (form !== eventForm || !blockDialog.open || saving) return;
  const key = blockCalendar.value;
  if (key === "pending") return;
  if (!key) return changeBlock(value);
  const event = {
    title:value.title,date:firstOccurrence(value),from:value.from,to:value.to,
    repeat:value.repeat,every:value.every,weekdays:value.weekdays,
    until:new Date(value.end + "T23:59:59").toISOString(),
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone
  };
  const signature = JSON.stringify([key,event]);
  if (form.signature !== signature) {
    form.requestId = crypto.randomUUID();
    form.signature = signature;
  }
  saving = true;
  blockForm.inert = true;
  blockError.textContent = "";
  try {
    await googleRequest("create",{family:form.family,key,event:{...event,requestId:form.requestId}});
  } catch (error) {
    blockError.textContent = error.message || "Could not save your Google event.";
    return;
  } finally {
    saving = false;
    blockForm.inert = false;
  }
  if (form !== eventForm || !blockDialog.open) return;
  blockDialog.close();
  selectedDay = event.date;
  resetGoogle();
  if (calendar.hidden) showCalendar(true,true);
  if (scheduleVisible()) scrollToMinute = Math.max(0,value.from-45);
  renderCalendar();
}
