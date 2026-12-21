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
      ? "Family members can see titles, add events and manage their own new Tree Do events. Only you can manage other visible events. Private events appear as Busy."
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
      reloadGoogle(true);
    }));
  }
  googleActions.append(googleButton("Disconnect",async () => {
    if (!confirm("Remove Google events from Tree Do for you and your family?")) {
      googleStatus.textContent = "Still connected.";
      return;
    }
    const {revoked} = await googleRequest("disconnect",{link});
    googleActions.replaceChildren();
    reloadGoogle(true);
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
function reloadGoogle(reset = false) {
  if (reset) resetGoogle();
  if (!userId || !board || calendar.hidden) return;
  if (!googlePeriod) return renderCalendar();
  googleRange(googlePeriod.first, googlePeriod.until, true);
}

// A local clock can skip an hour or repeat it. Reject skipped times rather
// than letting Date silently roll them forward. For edits prefer the original
// UTC offset when it still maps to the requested wall time.
function calendarInstant(day, time, original) {
  const wall = day + "T" + time;
  const local = new Date(wall);
  const matches = d => dayKey(d) === day && clockTime(d.getHours()*60+d.getMinutes()) === time;
  if (!matches(local)) throw Error(time + " doesn’t exist on this date in " +
    Intl.DateTimeFormat().resolvedOptions().timeZone + ". Choose another time.");
  if (original) {
    if (matches(original)) return original;
    const candidate = new Date(+local + (original.getTimezoneOffset()-local.getTimezoneOffset())*60000);
    if (matches(candidate)) return candidate;
  }
  return local;
}

function googleTimeLabel(start, end, from, to) {
  if (start.getTimezoneOffset() === end.getTimezoneOffset()) return clockTime(from)+"–"+clockTime(to);
  const offset = d => "UTC" + (d.getTimezoneOffset() > 0 ? "-" : "+") + clockTime(Math.abs(d.getTimezoneOffset()));
  return clockTime(from)+" "+offset(start)+" – "+clockTime(to)+" "+offset(end);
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
      // A repeated hour can make the end clock read earlier than the start.
      const to = finish > from ? finish : Math.min(1440,from + Math.max(1,(end-start)/60000));
      const timeLabel = !allDay && key === begin && key === last ?
        googleTimeLabel(start,end,from,finish) : clockTime(from)+"–"+clockTime(to);
      if (!days.has(key)) days.set(key,[]);
      days.get(key).push({...event,from,to,allDay,timeLabel,
        title:(event.letter ? event.letter + " · " : "") + event.title});
    }
  }
  for (const items of days.values()) items.sort((a,b)=>a.from-b.from);
  return days;
}

function googleRange(first,until,refresh = false) {
  if (!userId || calendar.hidden || currentList === "day") return;
  const family = currentList === "family" ? familyId : null;
  const key = [userId,family,first,until,Intl.DateTimeFormat().resolvedOptions().timeZone].join("/");
  const previous = googlePeriod?.key === key ? googlePeriod : null;
  if (previous && !refresh) return;
  if (!previous) resetGoogle();
  clearTimeout(googleTimer);
  const period = googlePeriod = {key,first,until,destination:previous?.destination};
  const midnight = day => new Date(day+"T00:00:00").toISOString();
  googleRequest("events",{family,start:midnight(first),end:midnight(until)}).then(result=>{
    if (googlePeriod !== period) return;
    period.destination = result.destination || null;
    const events = result.events || [];
    period.signature = JSON.stringify(events);
    googleMessage.textContent = result.partial ? "Some Google events are unavailable. Check Google Calendar in Settings." : "";
    // Unchanged events keep their DOM nodes, focus and scroll anchors.
    if (period.signature === previous?.signature) return;
    const hadEvents = googleDays.size > 0;
    googleDays = googleSegments(events,first,until);
    if (hadEvents || googleDays.size) renderCalendar();
  }).catch(()=>{
    if (googlePeriod !== period) return;
    if (googleDays.size) {
      googleDays.clear();
      renderCalendar();
    }
    period.destination = undefined;
    googleMessage.textContent = "Google Calendar unavailable. Tree Do tasks are still here.";
  });
  googleTimer = setTimeout(()=>{
    if (!document.hidden && !settingsOpen) reloadGoogle();
    else period.stale = true;
  },120000);
}
document.addEventListener("visibilitychange",()=>{
  if (!document.hidden && !settingsOpen && !calendar.hidden) reloadGoogle();
});

function googleOn(key) { return googleDays.get(key) || []; }

const googleDialog = document.getElementById("google-detail");
const googleEditor = document.getElementById("google-editor");
const eventField = name => document.getElementById("google-event-" + name);
let selectedEvent;
const googleAlerts = alertEditor(eventField("alerts"));
const scopeField = eventField("scope");
const repeatField = eventField("repeat");
const ruleDays = ["MO","TU","WE","TH","FR","SA","SU"];
weekdayButtons(eventField("days"));
const googleClocks = eventClocks("google-event-", () => eventField("start").value === eventField("end").value);
const googleAllDay = eventField("all-day");
const googleRangeFields = eventRange(eventField("start"),eventField("end"));
eventField("start").onchange = googleRangeFields.move;
googleAllDay.onchange = () => {
  for (const clock of Object.values(googleClocks)) clock.show(!googleAllDay.checked);
  eventField("note").textContent = (selectedEvent.edit?.recurring ? "Choose which occurrences to change. " : "") +
    (googleAllDay.checked ? "All day · Includes the end date." : "Times shown in " + Intl.DateTimeFormat().resolvedOptions().timeZone + ".");
};
function updateGoogleUnit() {
  const unit = {DAILY:"day", WEEKLY:"week", MONTHLY:"month", YEARLY:"year"}[repeatField.value];
  eventField("unit").textContent = unit ? unit + (eventField("every").value === "1" ? "" : "s") : "";
}
eventField("every").oninput = updateGoogleUnit;
function showPattern() {
  updateGoogleUnit();
  const custom = Boolean(repeatField.value && repeatField.value!=="keep");
  for (const id of ["every","until"]) {
    eventField(id).disabled=!custom;
    eventField(id).closest("label").hidden=!custom;
  }
  eventField("days").hidden=repeatField.value!=="WEEKLY";
  const hint=eventField("hint");
  hint.hidden=!repeatField.value;
  if (custom) hint.textContent="Leave Until blank to repeat indefinitely.";
  else if (repeatField.value==="keep") {
    const rule=selectedEvent.series.recurrence[0];
    const unit={DAILY:"day",WEEKLY:"week",MONTHLY:"month",YEARLY:"year"}[rule.match(/FREQ=([A-Z]+)/)?.[1]];
    const count=rule.match(/COUNT=(\d+)/)?.[1];
    const every=eventField("every").value;
    const days=rule.match(/BYDAY=([^;]+)/)?.[1];
    const until=eventField("until").value;
    hint.textContent=unit ? "Every "+(every==="1" ? unit : every+" "+unit+"s")+
      (days ? " · "+days.split(",").join(", ") : "")+(count ? " · "+count+" times" : "")+
      (until ? " · Until "+fullDay.format(asDay(until)) : "") : "Custom Google Calendar series";
  }
}
repeatField.onchange=()=>{
  showPattern();
  if (!eventField("until").disabled) eventField("until").scrollIntoView?.({block:"nearest"});
};
function setPattern(draft) {
  const series=draft.series;
  const whole=scopeField.value==="all" && series;
  const stamp=s=>s.date || dayKey(new Date(s.dateTime));
  const time=s=>s.date ? "" : clockTime(new Date(s.dateTime).getHours()*60+new Date(s.dateTime).getMinutes());
  draft.base=whole ? {start:stamp(series.start),end:series.end.date ? shiftDate(series.end.date,-1) : stamp(series.end),
    from:time(series.start),to:time(series.end)} : draft.fields;
  if (!draft.allDay && draft.base.to==="00:00" && draft.base.end>draft.base.start) {
    draft.base={...draft.base,end:shiftDate(draft.base.end,-1),to:"24:00"};
  }
  for (const name of ["start","end"]) {
    const input=eventField(name);
    input.value=draft.edit ? draft.base[name] : "";
    input.closest("label").hidden=input.disabled=!draft.edit;
  }
  googleRangeFields.sync();
  googleAllDay.checked=draft.allDay;
  googleAllDay.closest("label").hidden=!draft.edit;
  if (draft.edit) googleAllDay.onchange();
  for (const name of ["from","to"]) {
    const clock=googleClocks[name];
    clock.show(Boolean(draft.edit && !draft.allDay));
    if (draft.allDay) clock.value=name==="from" ? 540 : 600;
    else if (draft.edit) {
      const [hour,minute]=draft.base[name].split(":").map(Number);
      clock.value=hour*60+minute;
    }
  }
  if (draft.drop) {
    const {start,finish,from,to} = draft.drop;
    const adjusted = shiftDate(draft.base.start,daysBetween(draft.fields.start,start));
    eventField("start").value = adjusted;
    eventField("end").value = shiftDate(adjusted,daysBetween(start,finish));
    googleRangeFields.sync();
    if (!draft.allDay) {
      googleClocks.from.value = from;
      googleClocks.to.value = to;
    }
  }
  draft.startInstant=whole && !draft.allDay ? new Date(series.start.dateTime) : draft.start;
  draft.endInstant=whole && !draft.allDay ? new Date(series.end.dateTime) : draft.end;
  eventField("pattern").hidden=Boolean(draft.edit?.recurring && scopeField.value==="one");
  repeatField.options[0].hidden=!series || scopeField.value==="one";
  repeatField.value=repeatField.options[0].hidden ? "" : "keep";
  const rule=series?.recurrence[0] || "";
  eventField("every").value=rule.match(/INTERVAL=(\d+)/)?.[1] || 1;
  const until=rule.match(/UNTIL=(\d{4})(\d\d)(\d\d)(T\d\d)(\d\d)(\d\d)Z/);
  eventField("until").value=until ? dayKey(new Date(until[1]+"-"+until[2]+"-"+until[3]+until[4]+":"+until[5]+":"+until[6]+"Z")) :
    rule.match(/UNTIL=(\d{8})/)?.[1].replace(/(....)(..)(..)/,"$1-$2-$3") || "";
  const days=rule.match(/BYDAY=([A-Z,]+)/)?.[1].split(",") || [ruleDays[weekday(draft.base.start)]];
  [...eventField("days").children].forEach((b,i)=>b.setAttribute("aria-pressed",String(days.includes(ruleDays[i]))));
  showPattern();
}
scopeField.onchange=async()=>{
  const draft=selectedEvent;
  eventField("error").textContent="";
  if (scopeField.value!=="one" && !draft.series) {
    const {id,etag,key}=draft.edit;
    googleEditor.inert=true;
    try {
      draft.series=await googleRequest("series",{key,family:draft.family,event:{id,etag}});
    } catch(e) {
      if (draft!==selectedEvent) return;
      scopeField.value="one";
      eventField("error").textContent=e.message;
    } finally { if (draft===selectedEvent) googleEditor.inert=false; }
  }
  if (draft===selectedEvent) setPattern(draft);
};

function editedRule(draft) {
  const freq=repeatField.value;
  if (!freq) return null;
  let rule="RRULE:FREQ="+freq+";INTERVAL="+eventField("every").value;
  if (freq==="WEEKLY") {
    const days=[...eventField("days").children].flatMap((b,i)=>b.getAttribute("aria-pressed")==="true" ? [ruleDays[i]] : []);
    if (!days.length) throw Error("Pick at least one weekday.");
    rule+=";BYDAY="+days.join(",");
  }
  const end=eventField("until").value;
  if (end && end<eventField("start").value) throw Error("Choose a repeat end on or after the start.");
  if (end) rule+=";UNTIL="+(googleAllDay.checked ? end.replaceAll("-","") :
    new Date(end+"T23:59:59").toISOString().replace(/[-:]/g,"").replace(".000",""));
  return rule;
}

// Calendar drops and the full editor share midnight and DST handling.
function googleEventTimes(allDay,start,end,from,to,originalStart,originalEnd) {
  if (allDay) end = shiftDate(end,1);
  else {
    start = calendarInstant(start,from,originalStart).toISOString();
    if (to==="24:00") {
      end = shiftDate(end,1);
      to = "00:00";
    }
    end = calendarInstant(end,to,originalEnd).toISOString();
  }
  if (end<=start) throw Error("Choose an end after the start.");
  return {start,end};
}

async function dropGoogleEvent(source,range) {
  const family = currentList==="family" ? familyId : null;
  const {id,etag,key,recurring} = source.edit;
  if (recurring) return googleDetail(source,family,range);
  const event = {id,etag};
  saving = true;
  try {
    Object.assign(event,googleEventTimes(source.allDay,range.start,range.finish,clockTime(range.from),
      clockTime(range.to),new Date(source.start),new Date(source.end)));
    await googleRequest("update",{family,key,event});
    notice.textContent = "";
    refreshGoogleEvents();
  } catch (error) {
    showFailure(error);
    reloadGoogle();
  } finally {
    saving = false;
    if (queuedTab || pendingChecks.size) setTimeout(flushActions,0);
  }
}

function googleDetail(event, family = currentList==="family" ? familyId : null, drop = null) {
  const {edit,allDay=false} = event;
  const start = allDay ? asDay(event.start) : new Date(event.start);
  const end = allDay ? asDay(shiftDate(event.end,-1)) : new Date(event.end);
  const time = date => clockTime(date.getHours()*60+date.getMinutes());
  const fields = {
    title:event.title, start:dayKey(start), end:dayKey(end),
    from:allDay ? "" : time(start), to:allDay ? "" : time(end)
  };
  googleColour.reset(event,Boolean(family));
  eventField("colour").hidden = !edit;
  selectedEvent = {edit,allDay,fields,start,end,drop,colorId:googleColour.value,family};
  googleEditor.inert=false;
  eventField("title").value=edit ? fields.title : "";
  eventField("title").closest("label").hidden=eventField("title").disabled=!edit;
  scopeField.closest("label").hidden=!edit?.recurring;
  scopeField.value="one";
  eventField("location").value=event.location || "";
  eventField("location").readOnly=!edit;
  eventField("location").closest("label").hidden=!edit && !event.location;
  eventField("alerts").hidden=!edit;
  googleAlerts.reset(true,event.reminders);
  selectedEvent.alerts=JSON.stringify(googleAlerts.value);
  selectedEvent.location=event.location || "";
  setPattern(selectedEvent);
  eventField("pattern").hidden=!edit || Boolean(edit.recurring);
  eventField("name").textContent = edit ? "Edit Google event" : event.title;
  eventField("error").textContent = "";
  if (!edit) eventField("note").textContent = "Google Calendar · " + (event.when || shortDay.format(start) + " · " +
      (allDay ? "All day" : time(start) + "–" + time(end))) + " · Read-only";
  eventField("save").hidden = eventField("delete").hidden = !edit;
  eventField("cancel").textContent = edit ? "Cancel" : "Close";
  googleDialog.showModal();
}

function refreshGoogleEvents() {
  if (currentList==="day") return refreshForMe(true);
  if (!calendar.hidden) {
    const previous = googlePeriod;
    renderCalendar();
    if (previous === googlePeriod) reloadGoogle();
  } else if (upcoming) {
    upcoming.controller.abort();
    upcoming = {controller:new AbortController(),events:[],more:upcoming.more,message:"Loading calendar…"};
    filterTasks();
    loadUpcoming(upcoming);
  }
}

async function changeGoogleEvent(remove) {
  const draft = selectedEvent;
  if (saving || !draft?.edit || !googleDialog.open) return;
  const {edit,fields,family} = draft;
  const allDay = googleAllDay.checked;
  const error = eventField("error");
  error.textContent = "";
  const event = {id:edit.id,etag:edit.etag};
  const value = name => googleClocks[name] ? (allDay ? "" : clockTime(googleClocks[name].value)) : eventField(name).value;
  const series=edit.recurring && scopeField.value!=="one";
  if (series) {
    if (!draft.series?.etag) return;
    event.scope=scopeField.value;
    event.seriesTag=draft.series.etag;
  }
  if (remove) {
    const what = edit.recurring ? scopeField.selectedOptions[0].textContent.toLowerCase()+" of " : "";
    if (!confirm("Delete " + what + "“" + fields.title + "” from Google Calendar?")) return;
  } else {
    if (value("location")!==draft.location) event.location=value("location").trim();
    if (JSON.stringify(googleAlerts.value)!==draft.alerts) event.reminders=googleAlerts.value;
    if ((series && repeatField.value!=="keep") || (!edit.recurring && repeatField.value)) {
      try { event.rule=editedRule(draft); }
      catch(e) { error.textContent=e.message; return; }
      event.zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
    if (value("title") !== fields.title) {
      event.title = value("title").trim();
      if (!event.title) {
        error.textContent = "Enter an event title.";
        return;
      }
    }
    if (allDay!==draft.allDay) {
      if (series && repeatField.value==="keep" && draft.series.recurrence.some(rule=>rule.includes("UNTIL="))) {
        error.textContent="Choose the repeat pattern again to convert its end date.";
        return;
      }
      event.allDay=allDay;
      if (!allDay) event.zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
    if (allDay!==draft.allDay || ["start","end","from","to"].some(name => value(name)!==draft.base[name])) {
      try {
        Object.assign(event,googleEventTimes(allDay,value("start"),value("end"),value("from"),value("to"),
          draft.startInstant,draft.endInstant));
      } catch (e) {
        error.textContent = e.message;
        return;
      }
    }
    if (googleColour.value !== draft.colorId) event.colorId = googleColour.value || null;
    if (!["title","start","colorId","location","reminders","rule"].some(key=>key in event)) {
      googleDialog.close();
      return;
    }
  }
  if (!remove && event.scope==="future" && value("start")<fields.start) {
    error.textContent="The future series must start on or after the selected occurrence.";
    return;
  }
  if (!remove && series) {
    const warning=event.rule===null ? "Repetition will stop. The affected series will become a single event." :
      "Google may reset exceptions in the affected series.";
    if (!confirm("Change "+scopeField.selectedOptions[0].textContent.toLowerCase()+"? "+warning)) return;
  }
  saving = true;
  googleEditor.inert = true;
  try {
    await googleRequest(remove ? "delete" : "update",{family,key:edit.key,event});
    if (draft!==selectedEvent || !googleDialog.open) return;
    googleDialog.close();
    if (!remove && event.start && !calendar.hidden && event.scope!=="all") selectedDay = value("start");
    refreshGoogleEvents();
  } catch (e) {
    error.textContent = e.message || "Couldn’t change the Google event.";
    refreshGoogleEvents();
  } finally {
    saving = false;
    googleEditor.inert = false;
  }
}
googleEditor.onsubmit = e => { e.preventDefault(); changeGoogleEvent(false); };
eventField("delete").onclick = () => changeGoogleEvent(true);
eventField("close").onclick = eventField("cancel").onclick = () => { if (!saving) googleDialog.close(); };
googleDialog.oncancel = e => { if (saving) e.preventDefault(); };
googleDialog.onclose = () => {
  if (!googleDialog.open) {
    selectedEvent = undefined;
    googleEditor.reset();
    eventField("name").textContent = eventField("note").textContent = "";
  }
};

function googleRow(event) {
  const button = document.createElement("button");
  button.className = event.allDay ? "all-day" : "block-row";
  button.textContent = event.title;
  button.title = "Google Calendar · " + event.title;
  button.style.borderColor = eventColour(event);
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
    form.colour = destination?.colour;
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
  blockAlerts.reset(google);
  blockColour.setDefault(google ? eventForm.colour : undefined);
  document.getElementById("block-heading").textContent = google ? "New Google event" : "New time block";
  document.getElementById("block-save").textContent = google ? "Add event" : "Save";
  document.getElementById("series-note").textContent = "Until is the last date an occurrence can start.";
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
    location:value.location,reminders:blockAlerts.value,
    title:value.title,colorId:value.colorId,date:firstOccurrence(value),from:value.from,to:value.to,
    allDay:value.allDay,lastDate:shiftDate(firstOccurrence(value),value.spanDays),
    repeat:value.repeat,every:value.every,weekdays:value.weekdays,
    until:value.allDay ? value.end : new Date(value.end + "T23:59:59").toISOString(),
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone
  };
  try {
    if (!event.allDay) {
      calendarInstant(event.date,clockTime(event.from));
      if (event.to < 1440) calendarInstant(event.lastDate,clockTime(event.to));
    }
  } catch (e) {
    blockError.textContent = e.message;
    return;
  }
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
  const opening = calendar.hidden;
  if (opening) showCalendar(true,true);
  if (scheduleVisible() && !event.allDay) scrollToMinute = Math.max(0,value.from-45);
  if (opening) renderSchedule();
  else refreshGoogleEvents();
}
