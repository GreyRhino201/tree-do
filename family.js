// Supabase Auth JS 2.120.1, bundled locally to keep the app shell self-contained.
const project = "https://kxqpsijhhkohzaxhrved.supabase.co";
const publicKey = "sb_publishable_FCaSqQSmZr-HcNMrzCZVCQ_6pqkkHnh";
const auth = new TreeAuth.AuthClient({
  url: project + "/auth/v1",
  headers: { apikey: publicKey },
  storageKey: "tree-do-session",
  flowType: "implicit"
});
const byId = id => document.getElementById(id);
const appUrl = new URL("./", location.href).href;
const notice = byId("connection");
const loadStatus = byId("load-status");
let currentList = "personal";
// In For Me, board remains the private list. Keep the shared snapshot separate.
let dayFamily;
function sourceBoard(scope) {
  return currentList === "day" && scope === "family" ? dayFamily.board : board;
}
let userId;
let familyId;
let revision;
let loading = false;
let requestNumber = 0;
let settingsOpen = false;
let settingsFamily;
let settingsRequest = 0;
let queuedTab = null;

function showFailure(error) {
  notice.textContent = error.message || "Connection failed. Please try again.";
  byId("retry").hidden = !userId;
}

class RevisionConflict extends Error {}

async function rpc(scope, body = {}) {
  const { data: { session }, error } = await auth.getSession();
  if (error || !session || session.user.id !== userId) throw Error("Sign in again to continue.");
  const response = await fetch(project + "/rest/v1/rpc/tree_do_" + scope, {
    method: "POST",
    headers: {
      apikey: publicKey,
      Authorization: "Bearer " + session.access_token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  if (response.status === 409 && body.payload) throw new RevisionConflict();
  if (!response.ok) {
    if (response.status===422) throw Error("That colour is already taken. Choose another colour.");
    if (response.status === 401) throw Error("Your session expired. Sign out and sign in again.");
    if (response.status === 403) throw Error("Access denied. Refresh your list.");
    throw Error("Couldn’t update Tree Do. Check your connection or invitation and retry.");
  }
  return response.json();
}

function clearList() {
  cancelTaskHold();
  cancelCalendarHold();
  pendingChecks.clear();
  completionError = "";
  byId("overlap-dialog").close();
  reschedule.close();
  resetView();
  board = undefined;
  familyId = undefined;
  revision = undefined;
  list.replaceChildren();
  members = [];
  dayFamily = undefined;
  planning = false;
  dayPerson = "";
  byId("day-people").hidden = true;
  byId("day-people").replaceChildren();
  resetForMe();
  resetFilters();
  closeTaskDialog();
  resetSchedule();
  resetCalendar();
  categoryCreate.reset();
  categoryCreate.hidden = true;
  newCategory.textContent = "+ New category";
  newCategory.setAttribute("aria-expanded", "false");
  search.value = "";
  showSearch(false, false);
  showCompleted = false;
  status.textContent = "";
  byId("workspace").hidden = true;
  byId("setup").hidden = true;
  byId("icons").replaceChildren();
  byId("people").replaceChildren();
  byId("invite").reset();
  byId("invite").hidden = true;
  byId("family-title").textContent = "Family";
  byId("invitations").replaceChildren();
}

function hasDraft() {
  return taskHold || calendarHold || document.querySelector("dialog[open]") || categoryCreate.querySelector("input").value || list.querySelector(".category-rename");
}

function actionButton(label, callback) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.onclick = callback;
  return button;
}

function displayHoliday(data,roster) {
  const panel = byId("holiday");
  const form = byId("holiday-form");
  const start = byId("holiday-start"), end = byId("holiday-end");
  const chores = byId("holiday-chores"), reminders = byId("holiday-reminders");
  const everyone = byId("holiday-all"), selected = byId("holiday-selected");
  const people = byId("holiday-people"), stop = byId("holiday-stop");
  const error = form.querySelector("[role=alert]");
  const today = dayKey(new Date());
  const saved = data.board?.holiday;
  const holiday = saved?.end>=today ? saved : null;
  const active = holiday && holiday.start<=today;
  panel.hidden = !data.owner && !holiday;
  panel.open = false;
  byId("holiday-status").textContent = holiday ?
    (active ? "Until "+shortDay.format(asDay(holiday.end)) :
      shortDay.format(asDay(holiday.start))+" – "+shortDay.format(asDay(holiday.end))) : "Off";
  form.querySelector("fieldset").disabled = !data.owner;
  form.querySelector("footer").hidden = !data.owner;
  stop.hidden = !holiday;
  stop.textContent = active ? "End holiday" : "Cancel holiday";
  start.value = holiday?.start || today;
  end.value = holiday?.end || "";
  start.onchange = ()=>{ end.min = start.value>today ? start.value : today; };
  start.onchange();
  chores.checked = holiday?.chores ?? true;
  reminders.checked = holiday?.reminders ?? true;
  error.textContent = "";
  const chosen = new Set(roster.filter(p=>holiday?.people.includes(p.id)).map(p=>p.id));
  function setEveryone(all) {
    everyone.setAttribute("aria-pressed",String(all));
    selected.setAttribute("aria-pressed",String(!all));
    people.hidden = all;
  }
  everyone.onclick = ()=>setEveryone(true);
  selected.onclick = ()=>setEveryone(false);
  setEveryone(!holiday?.people.length);
  people.replaceChildren();
  for (const person of roster) {
    const button = actionButton("",()=>{
      if (chosen.has(person.id)) chosen.delete(person.id);
      else chosen.add(person.id);
      button.setAttribute("aria-pressed",String(chosen.has(person.id)));
    });
    button.title = memberName(person);
    button.setAttribute("aria-label",button.title);
    button.setAttribute("aria-pressed",String(chosen.has(person.id)));
    button.append(memberIcon(person));
    people.append(button);
  }

  async function persist(value) {
    if (!data.owner || saving || loading) return;
    saving = true;
    form.inert = true;
    error.textContent = "";
    try {
      // Merge with the newest tasks, without replacing another holiday edit.
      const latest = await rpc("family");
      if (!settingsOpen) return;
      if (data.id!==latest.id || !latest.owner) throw Error("Family access changed. Reopen Settings.");
      if (JSON.stringify(latest.board.holiday)!==JSON.stringify(saved)) throw new RevisionConflict();
      const result = await rpc("family",{action:"save",target:data.id,expected:latest.revision,
        payload:{...latest.board,holiday:value}});
      if (data.id!==settingsFamily || !settingsOpen) return;
      displayHoliday(result,familyMembers(result));
      if (currentList==="family" && familyId===result.id || currentList==="day" && dayFamily?.id===result.id) {
        const updated = familyBoard(result.board);
        if (currentList==="day") dayFamily = {id:result.id,revision:result.revision,board:updated};
        else { board = updated; revision = result.revision; }
        members = familyMembers(result);
        dismissUndo();
        render();
      }
    } catch (e) {
      error.textContent = e instanceof RevisionConflict ? "Family settings changed. Reopen Settings and try again." : e.message;
    } finally {
      saving = false;
      form.inert = false;
      if (queuedTab || pendingChecks.size) setTimeout(flushActions,0);
    }
  }
  stop.onclick = ()=>persist(null);
  form.onsubmit = event=>{
    event.preventDefault();
    if (!chores.checked && !reminders.checked) return error.textContent = "Choose what to pause.";
    if (!people.hidden && !chosen.size) return error.textContent = "Choose at least one person.";
    if (!validDate(start.value) || !validDate(end.value) || end.value<start.value || end.value<dayKey(new Date()))
      return error.textContent = "Choose a valid date range.";
    persist({start:start.value,end:end.value,chores:chores.checked,reminders:reminders.checked,
      people:people.hidden ? [] : [...chosen],zone:Intl.DateTimeFormat().resolvedOptions().timeZone});
  };
}

function displayFamily(data) {
  byId("family-loading").hidden = true;
  byId("invite").hidden = !data.owner;
  byId("family").hidden = false;
  byId("setup").hidden = true;
  byId("family-title").textContent = "Family · " + data.name;
  settingsFamily = data.id;
  const roster = familyMembers(data);
  displayHoliday(data,roster);
  byId("icons").replaceChildren(...roster.map(person => iconEditor(person, data.owner, data.id, roster)));
  if (data.owner) byId("icons").append(iconEditor(null,true,data.id,roster));
  const people = byId("people");
  people.replaceChildren();
  for (const person of data.people || []) {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = person.email + (person.id ? "" : " · Pending");
    const button = actionButton(person.id ? "Remove" : "Cancel invite", () => {
      if (person.id && !confirm("Remove " + person.email + " from this family?")) return;
      loadList("family", { action: person.id ? "remove" : "cancel", target: data.id, label: person.id || person.email });
    });
    row.append(name, button);
    people.append(row);
  }
}

function updateTabs() {
  for (const tab of byId("lists").querySelectorAll("button")) {
    const active = settingsOpen ? "settings-toggle" : currentList + "-list";
    tab.setAttribute("aria-pressed", String(tab.id === active));
  }
}

async function loadList(scope, params = {}, background = false, navigate = false) {
  if (saving || loading || !userId) return;
  const switching = scope !== currentList;
  const discard = !background && board && hasDraft();
  if (discard && !confirm("Discard unsaved edits and continue?")) return;
  const request = ++requestNumber;
  if (!background) {
    loading = true;
    byId("workspace").inert = true;
    loadStatus.hidden = false;
  }
  try {
    const [data, shared] = scope === "day"
      ? await Promise.all([rpc("personal"), rpc("family")])
      : [await rpc(scope, params)];
    if (request !== requestNumber || !userId || (navigate && queuedTab && queuedTab !== scope)) return;
    if (background && (settingsOpen || saving || loading || currentList !== scope)) return;
    const roster = scope === "personal" ? [] : familyMembers(shared || data);
    const changed = switching || !board || data.id !== familyId || data.revision !== revision ||
      shared?.revision !== dayFamily?.revision || shared?.id !== dayFamily?.id ||
      JSON.stringify(roster) !== JSON.stringify(members);
    if (!settingsOpen && scope==="personal") loadCalendarColumns();
    if (background && !changed) return;
    // Keep editors intact. Saving will pick up the newer revision.
    if (background && board && data.board && hasDraft()) return;
    const next = data.board && (scope==="family" ? familyBoard(data.board) : validateBoard(data.board));
    const nextFamily = shared?.board ? { id: shared.id, revision: shared.revision,
      board: familyBoard(shared.board) } : undefined;
    if (discard || switching || !data.board || data.id !== familyId) clearList();
    dayFamily = nextFamily;
    currentList = scope;
    updateTabs();
    notice.textContent = "";
    byId("retry").hidden = true;
    byId("setup").hidden = Boolean(next);
    if (!next) {
      displaySetup(data);
      if (navigate || !settingsOpen) openSettings(data);
      return;
    }
    members = roster;
    configureFilters();
    if (scope === "family") displayFamily(data);
    if (params.action === "invite") {
      byId("invite").reset();
      notice.textContent = "Invitation ready. Share the app link with them.";
    }
    familyId = data.id;
    revision = data.revision;
    board = next;
    applyCalendarColumns();
    byId("list-title").textContent = scope === "day" ? "For Me" : data.name || "Personal";
    byId("day-tools").hidden = scope !== "day";
    viewToggle.hidden = newCategory.hidden = scope === "day";
    add.title = scope === "day" ? "New personal task" : scheduleVisible() ? "Add time block" : "New task";
    byId("workspace").hidden = settingsOpen;
    if ((navigate && settingsOpen) || params.action === "create" || params.action === "join") closeSettings();
    add.disabled = newCategory.disabled = false;
    if (changed || discard) {
      dismissUndo();
      render();
    }
  } catch (error) {
    if (request === requestNumber && (!background || !notice.textContent)) showFailure(error);
  } finally {
    if (!background) {
      loading = false;
      loadStatus.hidden = true;
      byId("workspace").inert = false;
      if (queuedTab) resumeNavigation();
    }
  }
}

// Replay the user's operation, never a stale copy of the entire list.
// Only retry explicit revision conflicts: a timeout might have committed.
async function saveBoard(operation, undo, scope) {
  const request = ++requestNumber;
  const view = currentList;
  const sharedDay = view === "day" && scope === "family";
  const target = sharedDay ? dayFamily.id : familyId;
  const original = sourceBoard(scope);
  const initialRevision = sharedDay ? dayFamily.revision : revision;
  function checkSession() {
    if (request !== requestNumber || view !== currentList || target !== (sharedDay ? dayFamily?.id : familyId) || !userId) {
      throw Error("Account changed. Please refresh.");
    }
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    let base = original;
    let expected = initialRevision;
    if (scope === "family" || attempt > 0) {
      const latest = await rpc(scope);
      checkSession();
      if (!latest.board || latest.id !== target) throw Error("List access changed. Refresh your list.");
      expected = latest.revision;
      if (expected !== initialRevision) {
        base = scope==="family" ? familyBoard(latest.board) : validateBoard(latest.board);
      }
    }

    const next = structuredClone(base);
    operation(next.tasks, next.categories, base !== original, next);
    const payload = validateBoard(next);
    const args = { expected, payload };
    if (scope === "family") Object.assign(args, { action: "save", target });
    let result;
    try {
      result = await rpc(scope, args);
    } catch (error) {
      checkSession();
      if (!(error instanceof RevisionConflict)) throw error;
      await new Promise(resolve => setTimeout(resolve, 40 * (attempt + 1) + Math.random() * 80));
      checkSession();
      continue;
    }
    checkSession();
    if (undo) Object.assign(undo, { before: base.tasks, scope });
    if (scope === "family") {
      members = familyMembers(result);
      applyCalendarColumns();
      configureFilters();
    }
    // The family trigger can skip holiday occurrences on any task write.
    const committed = scope==="family" ? familyBoard(result.board) : payload;
    if (sharedDay) dayFamily = { id: target, revision: result.revision, board: committed };
    else {
      revision = result.revision;
      board = committed;
    }
    notice.textContent = "";
    byId("retry").hidden = true;
    return;
  }
  throw Error("This list is busy. Your change wasn’t saved. Try saving again.");
}

function resumeNavigation() {
  if (!queuedTab || !userId || loading || saving || pendingChecks.size) return;
  const scope = queuedTab;
  queuedTab = null;
  if (scope === "settings") {
    if (!settingsOpen) openSettings();
  } else if (scope === currentList && board) {
    if (settingsOpen) closeSettings();
    refreshVisible();
  } else {
    loadList(scope, {}, false, true);
  }
}

function navigateTo(scope) {
  queuedTab = scope;
  resumeNavigation();
}

for (const scope of ["personal", "family", "day"]) {
  byId(scope + "-list").onclick = () => navigateTo(scope);
}
byId("refresh-invites").onclick = () => loadList("family");
byId("retry").onclick = () => loadList(currentList);
byId("create-family").onsubmit = event => {
  event.preventDefault();
  const label = byId("family-name").value.trim();
  if (label) loadList("family", { action: "create", label });
};
byId("invite").onsubmit = event => {
  event.preventDefault();
  const label = byId("invite-email").value.trim().toLowerCase();
  if (label === byId("identity").textContent.toLowerCase()) {
    notice.textContent = "You’re already the owner.";
    return;
  }
  loadList("family", { action: "invite", target: settingsFamily, label });
};
byId("copy-url").onclick = async () => {
  try {
    await navigator.clipboard.writeText(appUrl);
    notice.textContent = "App link copied.";
  } catch { notice.textContent = appUrl; }
};

byId("login").onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    const { error } = await auth.signInWithOtp({
      email: byId("email").value.trim(), options: { emailRedirectTo: appUrl }
    });
    if (error) throw error;
    notice.textContent = "Check your inbox and spam folder.";
    byId("verify").hidden = false;
    button.textContent = "Resend";
  } catch (error) { showFailure(error); }
  finally { button.disabled = false; }
};
byId("verify").onsubmit = async event => {
  event.preventDefault();
  const { error } = await auth.verifyOtp({
    email: byId("email").value.trim(), token: byId("code").value.trim(), type: "email"
  });
  if (error) showFailure(error);
};
byId("logout").onclick = async () => {
  if (saving || loading || (hasDraft() && !confirm("Discard unsaved edits and sign out?"))) return;
  await disablePush(true);
  const { error } = await auth.signOut({ scope: "local" });
  if (error) showFailure(error);
};

auth.onAuthStateChange((event, session) => {
  if (event !== "INITIAL_SESSION" && session?.user.id === userId) return;
  if (userId && userId !== session?.user.id) {
    googleActions.replaceChildren();
    googleStatus.textContent = "";
    byId("google-detail").close();
    requestNumber++;
    queuedTab = null;
    settingsOpen = false;
    byId("settings-page").hidden = true;
    clearList();
    currentList = "personal";
    byId("create-family").reset();
    byId("login").reset();
    byId("verify").reset();
    byId("verify").hidden = true;
    byId("login").querySelector("button").textContent = "Send sign-in email";
    byId("retry").hidden = true;
    if (session) {
      location.replace(appUrl);
      return;
    }
  }
  userId = session?.user.id;
  resetCalendarColumns();
  loadStatus.hidden = !userId;
  byId("account").hidden = Boolean(userId);
  byId("login").hidden = Boolean(userId);
  byId("lists").hidden = !userId;
  updateTabs();
  byId("identity").textContent = session?.user.email || "";
  notice.textContent = "";
  if (userId) setTimeout(() => loadList("personal").then(finishGoogle), 0);
  else if (location.hash.includes("error=") || location.search.includes("error=")) {
    notice.textContent = "That sign-in link has expired or is invalid. Request a new email.";
    history.replaceState(null, "", appUrl);
  }
});

function refreshVisible() {
  if (!settingsOpen && userId && board && !document.hidden && !saving && !loading) {
    refreshForMe();
    loadList(currentList, {}, true);
  }
}
setInterval(refreshVisible, 30000);
document.addEventListener("visibilitychange", refreshVisible);
window.addEventListener("online", refreshVisible);

function pausedChore(source,task,date) {
  return source.holiday && date>=source.holiday.start && date<=source.holiday.end &&
    source.holidayChores.has(String(task.id));
}

function familyBoard(data) {
  const result = validateBoard(data);
  if (data.holiday) {
    result.holiday = data.holiday;
    result.holidayChores = new Set(data.holidayChores || []);
  }
  if (!result.categories.some(isChores)) appendItem(result.categories,{name:"Chores"});
  return result;
}

function familyMembers(data) {
  return (data.members || []).map(person => ({
    ...person, email: data.people?.find(entry => entry.id === person.id)?.email
  }));
}

function iconEditor(person, owner, target, roster) {
  const adding = !person;
  const profile = adding || person.profile;
  const card = document.createElement("details");
  const heading = document.createElement("summary");
  const editor = document.createElement("form");
  editor.className = "icon-editor";
  const name = document.createElement("span");
  name.textContent = adding ? "+ Add person without a login" :
    person.id===userId ? "Your icon" : person.name || person.email || "Family member";
  let preview = memberIcon(person || {letter:"+",colour:"#34664f"});
  if (!adding) heading.append(preview);
  heading.append(name);
  if (!owner && person.id!==userId) {
    const row = document.createElement("div");
    row.className = "profile-readonly";
    row.append(...heading.childNodes);
    return row;
  }
  card.append(heading,editor);
  const fullName = document.createElement("input");
  if (profile) {
    fullName.className = "profile-name";
    fullName.required = true;
    fullName.maxLength = 40;
    fullName.placeholder = "Name";
    fullName.setAttribute("aria-label","Name");
    fullName.value = person?.name || "";
    editor.append(fullName);
  }
  const letter = document.createElement("input");
  letter.type = "text";
  letter.maxLength = 1;
  letter.required = true;
  letter.pattern = "[A-Za-z]";
  letter.placeholder = "A";
  letter.value = person?.letter || "";
  letter.setAttribute("aria-label","Icon letter");
  editor.append(letter);
  if (adding) {
    editor.prepend(preview);
    let custom = false;
    letter.oninput = ()=>{ custom = Boolean(letter.value); };
    fullName.oninput = ()=>{
      if (!custom) letter.value = normalize(fullName.value.trim()).charAt(0).toUpperCase();
    };
  }
  const palette = document.createElement("div");
  palette.className = "event-colours";
  palette.setAttribute("role","group");
  palette.setAttribute("aria-label","Calendar colour");
  const choices = document.createElement("div");
  const colourName = document.createElement("small");
  palette.append(choices,colourName);
  let selected = person?.colorId || "";
  const submit = document.createElement("button");
  submit.textContent = adding ? "Add person" : "Save";
  const error = document.createElement("small");
  error.setAttribute("role","alert");
  function update() {
    const colour = selected ? eventColours.get(selected)[1] : "#34664f";
    const next = memberIcon({letter:letter.value.toUpperCase() || "?",colour});
    preview.replaceWith(next);
    preview = next;
    for (const button of choices.children) button.setAttribute("aria-pressed",String(button.value===selected));
    colourName.textContent = selected ? eventColours.get(selected)[0] : "No calendar colour";
  }
  if (owner) {
    for (const key of eventColours.keys()) {
      const button = eventSwatch(key);
      const used = key && roster.find(p=>p.id!==person?.id && p.colour.toLowerCase()===eventColours.get(key)[1]);
      if (!key) button.title = "No calendar colour";
      if (used) {
        button.disabled = true;
        button.title += " · "+memberName(used);
      }
      button.setAttribute("aria-label",button.title);
      button.onclick = ()=>{selected=key; update();};
      choices.append(button);
    }
    editor.append(palette);
  }
  editor.oninput = update;
  update();
  async function change(action,payload) {
    if (editor.inert) return;
    editor.inert = true;
    error.textContent = "";
    try {
      const data = await rpc("family",{action,target,label:person?.id,payload});
      if (!settingsOpen || target!==settingsFamily) return;
      displayFamily(data);
      if (currentList==="family" && target===familyId || currentList==="day" && target===dayFamily?.id) {
        members = familyMembers(data);
        applyCalendarColumns();
        if (action==="remove_person") await loadList(currentList);
        else render();
      }
    } catch (e) { error.textContent = e.message; }
    finally { editor.inert = false; }
  }
  editor.onsubmit = event=>{
    event.preventDefault();
    if (profile && !fullName.value.trim()) { error.textContent = "Enter a name."; return; }
    const payload = {letter:letter.value.toUpperCase()};
    if (profile) payload.name = fullName.value.trim();
    if (owner) payload.colour = selected ? eventColours.get(selected)[1] : null;
    change(adding ? "add_person" : profile ? "edit_person" : "icon",payload);
  };
  editor.append(submit);
  if (profile && !adding) {
    const remove = actionButton("Remove",()=>{
      if (confirm("Remove "+person.name+" from assignments and rotations? Their tasks will be kept.")) change("remove_person");
    });
    remove.className = "quiet-button";
    editor.append(remove);
  }
  editor.append(error);
  return card;
}

function displaySetup(data) {
  byId("family-loading").hidden = true;
  byId("family").hidden = true;
  byId("setup").hidden = false;
  const invites = byId("invitations");
  invites.replaceChildren();
  for (const invitation of data.invitations || []) {
    invites.append(actionButton("Join " + invitation.name, () =>
      loadList("family", { action: "join", target: invitation.id })));
  }
}

async function openSettings(existing) {
  const request = ++settingsRequest;
  closeFilters();
  resetBlockCategory();
  settingsOpen = true;
  updateTabs();
  byId("workspace").hidden = true;
  byId("settings-page").hidden = false;
  byId("family").hidden = byId("setup").hidden = true;
  byId("family-loading").hidden = false;
  byId("family-loading").textContent = "Loading family…";
  for (const toggle of document.querySelectorAll(".settings-toggle")) {
    const panel = byId(toggle.getAttribute("aria-controls"));
    setPanel(panel, toggle, Boolean(existing && panel.id === "family-panel"));
  }
  if (window.scrollY) window.scrollTo(0, 0);
  showColumnEditor();
  loadCalendarColumns();
  loadPushSettings();
  try {
    const data = existing || await rpc("family");
    if (!settingsOpen || request !== settingsRequest) return;
    byId("family-loading").hidden = true;
    if (data.id) displayFamily(data);
    else displaySetup(data);
  } catch (error) {
    if (settingsOpen && request === settingsRequest) byId("family-loading").textContent = error.message;
  }
}

function closeSettings() {
  settingsRequest++;
  settingsOpen = false;
  if (!calendar.hidden && (!googlePeriod || googlePeriod.stale)) reloadGoogle();
  if (calendar.hidden && board && currentList !== "day") filterTasks();
  if (currentList==="day" && board) refreshForMe(true);
  byId("settings-page").hidden = true;
  updateTabs();
  byId("workspace").hidden = !board;
  if (scheduleVisible() && colourView) {
    if (colourMode.hidden) setScheduleMode(true);
    renderSchedule();
  }
  if (window.scrollY) window.scrollTo(0, 0);
}
byId("settings-toggle").onclick = () => navigateTo("settings");

const pushOptions = byId("push-options");
const pushInfo = byId("push-info");
let pushKey;
let pushRegistration;
function setPushState(enabled) {
  byId("push-enable").textContent = enabled ? "Save preferences" : "Enable notifications";
  byId("push-off").hidden = byId("push-test").hidden = !enabled;
}

async function loadPushSettings() {
  pushOptions.hidden = true;
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
    pushInfo.textContent = "On iPhone or iPad, add Tree Do to your Home Screen and open it there. Otherwise use a browser with Web Push.";
    return;
  }
  pushInfo.textContent = "Checking this device…";
  try {
    pushRegistration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(Error("The app isn’t ready for notifications. Reload and try again.")), 8000))
    ]);
    const subscription = await pushRegistration.pushManager.getSubscription();
    const data = await rpc("device", { subscription });
    pushKey = data.key;
    if (!pushKey) throw Error("Notification setup is pending.");
    const fields = pushOptions.elements;
    pushOptions.reset();
    if (data.enabled) {
      fields.reminders.checked = data.prefs.reminders;
      fields.assignments.checked = data.prefs.assignments;
      fields.digest.checked = Boolean(data.prefs.summary);
      fields.summary.value = data.prefs.summary || "08:00";
    }
    setPushState(data.enabled);
    pushInfo.textContent = data.enabled ? "Notifications are on for this device." : "Notifications are off on this device.";
    pushOptions.hidden = false;
  } catch (error) { pushInfo.textContent = error.message; }
}

pushOptions.onsubmit = async event => {
  event.preventDefault();
  const fields = pushOptions.elements;
  if (fields.digest.checked && !fields.summary.value) {
    pushInfo.textContent = "Choose a time for the daily summary.";
    return;
  }
  byId("push-enable").disabled = true;
  try {
    if (Notification.permission !== "granted" && await Notification.requestPermission() !== "granted") {
      throw Error("Allow Tree Do notifications in your device settings to continue.");
    }
    const manager = pushRegistration.pushManager;
    const subscription = await manager.getSubscription() || await manager.subscribe({
      userVisibleOnly: true, applicationServerKey: pushKey
    });
    const prefs = { reminders: fields.reminders.checked, assignments: fields.assignments.checked,
      summary: fields.digest.checked ? fields.summary.value : null };
    await rpc("device", { action: "enable", subscription, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, prefs });
    setPushState(true);
    pushInfo.textContent = "Saved for this device. Tap Test to check delivery.";
  } catch (error) { pushInfo.textContent = error.message; }
  finally { byId("push-enable").disabled = false; }
};

async function disablePush(signingOut = false) {
  if (!("serviceWorker" in navigator && "PushManager" in window)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration(appUrl);
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      const json = subscription.toJSON();
      await subscription.unsubscribe();
      await rpc("device", { action: "disable", subscription: json });
    }
    setPushState(false);
    pushInfo.textContent = "Notifications are off on this device.";
  } catch (error) {
    if (!signingOut) pushInfo.textContent = error.message;
  }
}
byId("push-off").onclick = () => disablePush();
byId("push-test").onclick = async () => {
  try {
    const subscription = await pushRegistration.pushManager.getSubscription();
    await rpc("device", { action: "test", subscription });
    pushInfo.textContent = "Test queued. Allow up to a minute for delivery.";
  } catch (error) { pushInfo.textContent = error.message; }
};
