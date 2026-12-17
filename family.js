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
let currentList = "personal";
let userId;
let familyId;
let revision;
let loading = false;
let requestNumber = 0;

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
    if (response.status === 401) throw Error("Your session expired. Sign out and sign in again.");
    if (response.status === 403) throw Error("Access denied. Refresh your list.");
    throw Error("Couldn’t update Tree Do. Check your connection or invitation and retry.");
  }
  return response.json();
}

function clearList() {
  resetView();
  board = undefined;
  familyId = undefined;
  revision = undefined;
  list.replaceChildren();
  form.reset();
  resetCalendar();
  categoryCreate.reset();
  categoryCreate.hidden = true;
  newCategory.textContent = "+ New category";
  newCategory.setAttribute("aria-expanded", "false");
  search.value = "";
  showCompleted = false;
  status.textContent = "";
  byId("workspace").hidden = true;
  byId("setup").hidden = true;
  byId("family").open = false;
  byId("people").replaceChildren();
  byId("invite").reset();
  byId("invite").hidden = true;
  byId("family-title").textContent = "Account";
  byId("invitations").replaceChildren();
  setPanel(backupActions, backupToggle, false);
}

function hasDraft() {
  return field.value || quickDue.value || dayInput.value || categoryCreate.querySelector("input").value ||
    list.querySelector(".title-editor, .category-rename, input:focus") ||
    [...list.querySelectorAll("input")].some(input => input.value) ||
    [...categoryTaskDrafts.values()].some(Boolean);
}

function actionButton(label, callback) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.onclick = callback;
  return button;
}

function displayFamily(data) {
  byId("invite").hidden = !data.owner;
  byId("family-title").textContent = data.owner ? "Manage family & account" : "Account";
  const people = byId("people");
  people.replaceChildren();
  for (const person of data.people || []) {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = person.email + (person.id ? "" : " · Pending");
    const button = actionButton(person.id ? "Remove" : "Cancel invite", () => {
      if (person.id && !confirm("Remove " + person.email + " from this family?")) return;
      loadList("family", { action: person.id ? "remove" : "cancel", target: familyId, label: person.id || person.email });
    });
    row.append(name, button);
    people.append(row);
  }
}

async function loadList(scope, params = {}, background = false) {
  if (saving || loading || !userId) return;
  const switching = scope !== currentList;
  const discard = !background && board && hasDraft();
  if (discard && !confirm("Discard unsaved edits and continue?")) return;
  const request = ++requestNumber;
  if (!background) {
    loading = true;
    byId("workspace").inert = true;
    notice.textContent = "Connecting…";
  }
  try {
    const data = await rpc(scope, params);
    if (request !== requestNumber || !userId) return;
    if (background && (saving || loading || currentList !== scope)) return;
    const changed = switching || !board || data.id !== familyId || data.revision !== revision;
    if (background && !changed) {
      if (scope === "family" && !byId("family").open) displayFamily(data);
      return;
    }
    // Keep editors intact. Saving will pick up the newer revision.
    if (background && board && data.board && hasDraft()) return;
    const next = data.board && readBackup(JSON.stringify({ ...data.board, version: 2 }));
    if (discard || switching || !data.board || data.id !== familyId) clearList();
    currentList = scope;
    for (const name of ["personal", "family"]) {
      byId(name + "-list").setAttribute("aria-pressed", String(scope === name));
    }
    notice.textContent = "";
    byId("retry").hidden = true;
    byId("setup").hidden = Boolean(next);
    if (!next) {
      const invites = byId("invitations");
      for (const invitation of data.invitations) {
        invites.append(actionButton("Join " + invitation.name, () =>
          loadList("family", { action: "join", target: invitation.id })));
      }
      return;
    }
    if (scope === "family") displayFamily(data);
    if (params.action === "invite") {
      byId("invite").reset();
      notice.textContent = "Invitation ready. Share the app link with them.";
    }
    familyId = data.id;
    revision = data.revision;
    board = next;
    byId("list-title").textContent = data.name || "Personal";
    byId("workspace").hidden = false;
    add.disabled = exportButton.disabled = importButton.disabled = newCategory.disabled = false;
    if (changed || discard) {
      dismissUndo();
      render();
    }
  } catch (error) {
    if (request === requestNumber && (!background || !notice.textContent)) showFailure(error);
  } finally {
    if (!background) {
      loading = false;
      byId("workspace").inert = false;
    }
  }
}

// Replay the user's operation, never a stale copy of the entire list.
// Only retry explicit revision conflicts: a timeout might have committed.
async function saveBoard(operation, undo) {
  const request = ++requestNumber;
  const scope = currentList;
  const target = familyId;
  const original = board;
  const initialRevision = revision;
  function checkSession() {
    if (request !== requestNumber || scope !== currentList || target !== familyId || !userId) {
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
        base = readBackup(JSON.stringify({ ...latest.board, version: 2 }));
      }
    }

    const next = structuredClone(base);
    operation(next.tasks, next.categories, base !== original);
    const payload = readBackup(JSON.stringify({ ...next, version: 2 }));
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
    if (undo) undo.before = base.tasks;
    revision = result.revision;
    board = payload;
    notice.textContent = "";
    byId("retry").hidden = true;
    return;
  }
  throw Error("This list is busy. Your change wasn’t saved. Try saving again.");
}

byId("personal-list").onclick = () => loadList("personal");
byId("family-list").onclick = byId("refresh-invites").onclick = () => loadList("family");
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
  loadList("family", { action: "invite", target: familyId, label });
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
  const { error } = await auth.signOut({ scope: "local" });
  if (error) showFailure(error);
};

auth.onAuthStateChange((event, session) => {
  if (event !== "INITIAL_SESSION" && session?.user.id === userId) return;
  if (userId && userId !== session?.user.id) {
    requestNumber++;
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
  byId("account").hidden = Boolean(userId);
  byId("login").hidden = Boolean(userId);
  byId("family").hidden = byId("lists").hidden = !userId;
  byId("identity").textContent = session?.user.email || "";
  notice.textContent = "";
  if (userId) setTimeout(() => loadList("personal"), 0);
  else if (location.hash.includes("error=") || location.search.includes("error=")) {
    notice.textContent = "That sign-in link has expired or is invalid. Request a new email.";
    history.replaceState(null, "", appUrl);
  }
});

function refreshVisible() {
  if (userId && board && !document.hidden && !saving && !loading) loadList(currentList, {}, true);
}
setInterval(refreshVisible, 30000);
document.addEventListener("visibilitychange", refreshVisible);
window.addEventListener("online", refreshVisible);
