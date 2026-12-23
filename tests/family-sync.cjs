// Run with Node 24 and jsdom installed. No network or real accounts are used.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { JSDOM } = require("jsdom");
const read = file => readFileSync(__dirname + "/../" + file, "utf8");

async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("Timed out waiting for the app");
}

async function client(t, id, server) {
  const { window } = new JSDOM(read("index.html"), {
    url: "https://tree.test/", runScripts: "outside-only", pretendToBeVisual: true
  });
  t.after(() => window.close());
  const session = { user: { id: id.repeat(8) + "-1111-4111-8111-111111111111" }, access_token: id };
  if (server.legacy) window.localStorage.setItem("tree-do-calendar-columns/"+session.user.id,JSON.stringify(server.legacy));
  window.TreeAuth = { AuthClient: class {
    getSession() { return { data: { session } }; }
    onAuthStateChange(callback) { callback("INITIAL_SESSION", session); }
  }};
  Object.assign(window, {
    structuredClone, AbortSignal, AbortController, confirm: () => true, matchMedia: () => ({ matches: true }),
    fetch: async (url, options) => {
      const args = JSON.parse(options.body);
      if (url.endsWith("/google-calendar-callback")) {
        return Response.json(server.google ? await server.google(args,id,options.signal) : {events:[],destination:null});
      }
      if (url.endsWith("_calendar_categories")) {
        if (args.payload) {
          if (JSON.stringify(server.columns[id] ?? null)!==JSON.stringify(args.expected)) return new Response(null,{status:409});
          server.columns[id]=args.payload;
        }
        return Response.json({personal:server.columns[id] ?? null});
      }
      if (url.endsWith("_personal")) {
        const personal = server.private[id] ??= { revision: 0, board: { tasks: [], categories: [] } };
        if (args.payload) {
          if (args.expected !== personal.revision) return new Response(null, { status: 409 });
          personal.revision++;
          personal.board = args.payload;
        }
        return Response.json(personal);
      }
      if (args.action === "save") {
        assert.equal(args.target, server.data.id);
        server.writes++;
        if (server.barrier) await server.barrier();
        if (args.expected !== server.data.revision) {
          server.conflicts++;
          return new Response(null, { status: 409 });
        }
        server.data.revision++;
        server.data.board = args.payload;
      }
      return Response.json(server.data);
    }
  });
  for (const dialog of window.document.querySelectorAll("dialog")) {
    dialog.showModal ??= () => { dialog.open = true; };
    dialog.close ??= () => { dialog.open = false; };
  }
  window.eval(read("quick-entry.js") + "\n" + read("app.js") + "\n" + read("drag.js") + "\n" + read("schedule.js") + "\n" + read("google.js") + "\n" + read("family.js"));
  const find = selector => window.document.querySelector(selector);
  await until(() => !find("#workspace").hidden);
  find("#family-list").click();
  await until(() => find("#list-title").textContent === "Shared");
  return find;
}

function shared() {
  return { data: { id: "shared", name: "Shared", revision: 0, board: { tasks: [], categories: [] } },
    columns: {}, private: {}, conflicts: 0, writes: 0 };
}

function add(find, title) {
  if (!find(".title-editor")) find("#new-task").click();
  find("#task").value = title;
  find(".title-editor").requestSubmit();
}

test("simultaneous additions survive a collision and stale undo cannot overwrite them", async t => {
  const server = shared();
  const a = await client(t, "a", server);
  const b = await client(t, "b", server);
  // Both writers must arrive with the same revision before either can commit.
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  server.barrier = () => {
    if (server.writes === 2) release();
    return waiting;
  };
  add(a, "Bread");
  add(b, "Milk");
  await until(() => !a(".title-editor") && !b(".title-editor"));
  assert.equal(server.conflicts, 1);
  assert.deepEqual(server.data.board.tasks.map(item => item.title).sort(), ["Bread", "Milk"]);
  assert.equal(new Set(server.data.board.tasks.map(item => item.id)).size, 2);
  a(".task-check").click();
  await until(() => !a("#undo-bar").hidden);
  add(b, "Tea");
  await until(() => !b(".title-editor"));
  a("#undo").click();
  await until(() => !a("#retry").hidden);
  assert.equal(server.data.board.tasks.length, 3);
  assert.equal(server.data.board.tasks.filter(task => task.done).length, 1);
});

test("independent fields merge and conflicting titles preserve the pending draft", async t => {
  const server = shared();
  server.data.board.tasks.push({ id: 1, title: "Plan", done: false });
  const a = await client(t, "a", server);
  const b = await client(t, "b", server);
  a(".task-title").click();
  b(".task-title").click();
  a(".title-editor input").value = "New plan";
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  b(".title-editor input[type=date]").value = "2030-03-20";
  b(".title-editor").requestSubmit();
  await until(() => !b(".title-editor"));
  assert.deepEqual(server.data.board.tasks[0], { id: 1, title: "New plan", done: false, dueBy: "2030-03-20" });
  a(".task-title").click();
  b(".task-title").click();
  a(".title-editor input").value = "First";
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  b(".title-editor input").value = "Second";
  b(".title-editor").requestSubmit();
  await until(() => !b("#retry").hidden);
  assert.ok(b("#task-dialog").open);
  assert.ok(b(".title-editor [role=alert]").textContent);
  assert.equal(b(".title-editor input").value, "Second");
  assert.equal(server.data.board.tasks[0].title, "First");
});

test("stale deletion cannot remove a new subtask", async t => {
  const server = shared();
  server.data.board.tasks.push({ id: 1, title: "Dinner", done: false });
  const a = await client(t, "a", server);
  const b = await client(t, "b", server);
  a(".task-fold").click();
  a(".title-editor input").value = "Get pasta";
  a(".title-editor").requestSubmit();
  await until(() => a("li li"));
  b(".task-options").click();
  b(".task-delete").click();
  await until(() => !b("#retry").hidden);
  assert.equal(server.data.board.tasks.length, 2);
  assert.equal(server.writes, 1);
  assert.equal(server.data.board.tasks[1].title, "Get pasta");
});

test("repeat advances through leap day, retains member and reminder and can be undone", async t => {
  const server = shared();
  const id = "aaaaaaaa-1111-4111-8111-111111111111";
  server.data.members = [{ id, letter: "A", colour: "#126548" }];
  const a = await client(t, "a", server);
  a("#new-task").click();
  a(".title-editor input[type=date]").value = "2096-01-31";
  a(".title-editor select[aria-label=Repeat]").value = "month";
  a(".title-editor input[type=time]").value = "07:45";
  a(".title-editor .member-choices button").click();
  add(a, "Change filter");
  await until(() => a("#tasks time"));
  assert.equal(a("#tasks .member-icon").textContent, "A");
  a(".task-check").click();
  await until(() => a("#tasks time").dateTime === "2096-02-29");
  a(".task-check").click();
  await until(() => a("#tasks time").dateTime === "2096-03-31");
  const task = server.data.board.tasks[0];
  assert.equal(task.assignee, id);
  assert.equal(task.done, false);
  assert.equal(task.remind, "07:45");
  a("#undo").click();
  await until(() => a("#tasks time").dateTime === "2096-02-29");
  a("#settings-toggle").click();
  await until(() => !a("#settings-page").hidden);
  assert.equal(a("#workspace").hidden, true);
  a("#family-list").click();
  assert.equal(a("#workspace").hidden, false);
});

test("completion records the member and My tasks keeps assigned subtasks visible", async t => {
  const server = shared();
  const id = "aaaaaaaa-1111-4111-8111-111111111111";
  server.data.members = [{ id, letter:"A", colour:"#996644" }];
  server.data.board.tasks = [
    {id:1,title:"House",done:false},
    {id:2,title:"Vacuum",parentId:1,assignee:id,done:false},
    {id:3,title:"Dust",parentId:1,done:false}
  ];
  const a = await client(t,"a",server);
  a("#mine").click();
  assert.equal(a(".task-branch").hidden,false);
  assert.equal(a("li[data-id='3']").hidden,true);
  a("li[data-id='2'] .task-check").click();
  await until(() => !a("#undo-bar").hidden);
  assert.equal(server.data.board.tasks[1].completedBy,id);
  assert.equal(server.data.board.tasks[0].done,false);
});

test("calendar entry saves recurrence, reminder and assignment on the selected day", async t => {
  const server = shared();
  const id = "aaaaaaaa-1111-4111-8111-111111111111";
  server.data.members = [{ id, letter: "A", colour: "#126548" }];
  const a = await client(t, "a", server);
  a("#view-toggle").click();
  a("#days button").click();
  a("#new-task").click();
  a(".title-editor input[type=text]").value = "Bins";
  a(".title-editor select[aria-label=Repeat]").value = "week";
  a(".title-editor input[type=number]").value = "2";
  a(".title-editor input[type=time]").value = "19:00";
  a(".title-editor select[aria-label='Reminder day']").selectedIndex = 1;
  a(".title-editor .member-choices button").click();
  a(".title-editor").requestSubmit();
  await until(() => a("#agenda .member-icon"));
  const task = server.data.board.tasks[0];
  assert.ok(task.dueBy.endsWith("-01"));
  assert.equal(task.assignee, id);
  assert.equal(task.repeat, "week");
  assert.equal(task.every, 2);
  assert.equal(task.early, true);
  assert.equal(task.remind, "19:00");
  a("#agenda .task-title").click();
  assert.equal(a("#task").value, "Bins");
  a(".title-editor input[type=date]").value = "2030-07-14";
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  assert.equal(a("#calendar").hidden, false);
  assert.ok(a("#agenda .task-title").textContent.includes("Bins"));
  assert.equal(server.data.board.tasks[0].dueBy, "2030-07-14");
});

test("assignment icons switch and clear the saved assignee without a dropdown", async t => {
  const server = shared();
  const first = "aaaaaaaa-1111-4111-8111-111111111111";
  const second = "bbbbbbbb-1111-4111-8111-111111111111";
  server.data.members = [
    { id: first, letter: "A", colour: "#126548" },
    { id: second, letter: "B", colour: "#7448aa" }
  ];
  server.data.board.tasks = [{ id: 1, title: "Laundry", done: false, assignee: first }];
  const a = await client(t, "a", server);
  a(".task-title").click();
  assert.equal(a('.title-editor select[aria-label="Assign to"]'), null);
  const selected = '.title-editor .member-choices [aria-pressed="true"]';
  assert.equal(a(selected).value, first);
  a(".title-editor .member-choices button:last-child").click();
  assert.equal(a(selected).value, second);
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  assert.equal(server.data.board.tasks[0].assignee, second);
  a(".task-title").click();
  a(selected).click();
  assert.equal(a(selected), null);
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  assert.equal(server.data.board.tasks[0].assignee, undefined);
});

test("opening editors and details never focuses a form field or selects the task title", async t => {
  const server = shared();
  server.data.board.categories = [{ id: 1, name: "Home" }];
  server.data.board.tasks = [{ id: 1, title: "Clean", done: false, categoryId: 1 }];
  const a = await client(t, "a", server);
  const doc = a("#workspace").ownerDocument;
  const focused = [];
  doc.addEventListener("focusin", event => {
    if (event.target.matches("input, select, textarea")) focused.push(event.target.outerHTML);
  });
  a(".task-title").click();
  const title = a(".title-editor input");
  assert.equal(title.selectionStart, title.selectionEnd);
  a(".title-editor footer button").click();
  a("#new-task").click();
  assert.equal(a("#task").value, "");
  assert.equal(a(".task-category select").value, "0");
  a("#task-close").click();
  a(".task-fold").click();
  assert.equal(a(".title-editor small").textContent, "Under Clean");
  a("#task-close").click();
  a(".category-heading > .category-icon").click();
  assert.equal(a(".task-category select").value, "1");
  a("#task-close").click();
  a(".category-edit").click();
  a("#new-category").click();
  a("#view-toggle").click();
  a("#new-task").click();
  assert.ok(a(".title-editor input[type=date]").value);
  assert.deepEqual(focused, []);
  assert.equal(server.writes, 0);
});

test("category popup adds a task and the editor can move it", async t => {
  const server = shared();
  server.data.board.categories = [{ id: 1, name: "Home" }, { id: 2, name: "Garden" }];
  const a = await client(t, "a", server);
  a('[data-category="1"] .category-icon').click();
  add(a, "Plant herbs");
  await until(() => !a(".title-editor"));
  a('[data-category="1"] .task-title').click();
  a(".task-category select").value = "2";
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  assert.equal(a('[data-category="2"] .task-title').textContent, "Plant herbs");
  assert.equal(server.data.board.tasks.length, 1);
  assert.equal(server.data.board.tasks[0].categoryId, 2);
});

function select(find, selector, value) {
  const box = find(selector);
  box.value = value;
  box.dispatchEvent(new box.ownerDocument.defaultView.Event("change", { bubbles: true }));
}

async function myDay(find) {
  find("#day-list").click();
  await until(() => !find("#day-tools").hidden);
}

test("For Me keeps identical personal and family IDs separate through edits, completion and undo", async t => {
  const server = shared();
  const id = "aaaaaaaa-1111-4111-8111-111111111111";
  const today = new Date();
  const dueBy = [today.getFullYear(), String(today.getMonth()+1).padStart(2,"0"), String(today.getDate()).padStart(2,"0")].join("-");
  server.data.members = [{ id, letter: "A", colour: "#126548" }];
  server.data.board.tasks = [
    { id: 1, title: "Shared task", done: false, dueBy, assignee: id },
    { id: 2, title: "Unassigned", done: false, dueBy }
  ];
  server.private.a = { revision: 0, board: { tasks: [
    { id: 1, title: "Private", done: false, dueBy: "2001-02-03" },
    { id: 2, title: "Later", done: false, dueBy: "2099-12-31" },
    { id: 3, title: "Finished", done: true, dueBy }
  ], categories: [] } };
  const a = await client(t, "a", server);
  await myDay(a);
  assert.equal(a("#tasks ul").children.length, 2);
  assert.ok(a('[data-scope=personal][data-id="1"]'));
  a("[data-scope=family] .task-title").click();
  a("#task-priority").value = "Urgent";
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  assert.equal(server.data.board.tasks[0].priority, "Urgent");
  a("[data-scope=family] .task-check").click();
  await until(() => !a("#undo-bar").hidden);
  assert.equal(server.data.board.tasks[0].completedBy, id);
  a("#undo").click();
  await until(() => a("#undo-bar").hidden);
  assert.equal(server.data.board.tasks[0].done, false);
  assert.equal(server.private.a.revision, 0);
  add(a, "Only me");
  await until(() => !a(".title-editor"));
  assert.equal(server.private.a.board.tasks.at(-1).dueBy, dueBy);
  assert.equal(server.data.board.tasks.length, 2);
  assert.equal(server.data.board.myDay, undefined);
});

test("daily picks sync privately, expire, and do not alter the family task", async t => {
  const server = shared();
  server.data.board.tasks = [{ id: 1, title: "Garden", done: false }];
  const a = await client(t, "a", server);
  await myDay(a);
  a("#plan-day").click();
  a(".day-pick").click();
  await until(() => a('.day-pick[aria-pressed="true"]'));
  assert.equal(server.writes, 0);
  assert.deepEqual(server.private.a.board.myDay.picks, ["shared/1"]);
  const b = await client(t, "b", server);
  await myDay(b);
  assert.equal(b("#tasks li"), null);
  const same = await client(t, "a", server);
  await myDay(same);
  assert.ok(same("#tasks li"));
  server.private.a.board.myDay.date = "2001-01-01";
  server.private.a.revision++;
  same("#day-list").click();
  await until(() => !same("#tasks li"));
  assert.equal(server.writes, 0);
});

test("priority sorting is temporary and combined filters reveal matching subtasks", async t => {
  const server = shared();
  server.data.board.tasks = [
    { id: 1, title: "Zebra", priority: "Low", done: false },
    { id: 2, title: "Apple", priority: "Urgent", done: false },
    { id: 3, title: "Nested", parentId: 1, priority: "High", dueBy: "2001-01-01", done: false }
  ];
  const a = await client(t, "a", server);
  a(".category-fold").click();
  a("#filter-toggle").click();
  select(a, "#sort-order", "priority");
  assert.equal(a("#tasks li").dataset.id, "2");
  select(a, "#priority-filter", "High");
  select(a, "#due-filter", "late");
  assert.equal(a(".category-tasks").hidden, false);
  assert.equal(a("#branch-1").hidden, false);
  assert.equal(a('li[data-id="2"]').hidden, true);
  assert.equal(a('li[data-id="3"]').hidden, false);
  a("#filter-reset").click();
  assert.equal(a(".category-tasks").hidden, true);
  assert.equal(a("#tasks li").dataset.id, "1");
  assert.equal(a('li[data-id="2"]').hidden, false);
  assert.equal(server.writes, 0);
});

test("Settings keeps the tab bar and gives the active underline back to each list", async t => {
  const a = await client(t, "a", shared());
  function active(id) {
    assert.equal(a("#lists").hidden, false);
    assert.equal(a("#lists").querySelectorAll('[aria-pressed=true]').length, 1);
    assert.equal(a("#lists [aria-pressed=true]").id, id);
  }
  for (const tab of ["personal-list", "day-list", "family-list"]) {
    a("#settings-toggle").click();
    active("settings-toggle");
    assert.equal(a("#settings-page h1").textContent, "Settings");
    a("#shortcuts-toggle").click();
    a("#settings-toggle").click();
    assert.equal(a("#shortcuts").hidden, false);
    a("#" + tab).click();
    await until(() => a("#settings-page").hidden);
    active(tab);
    assert.equal(a("#workspace").hidden, false);
  }
});

function typeTitle(find, value) {
  const input = find("#task");
  input.value = value;
  input.dispatchEvent(new input.ownerDocument.defaultView.Event("input", { bubbles: true }));
}

test("quick entry previews a combined task, preserves overrides and saves the clean title", async t => {
  const server = shared();
  const id = "aaaaaaaa-1111-4111-8111-111111111111";
  server.data.members = [{ id, letter: "K", colour: "#126548" }];
  server.data.board.categories = [{ id: 8, name: "Shopping list" }];
  const a = await client(t, "a", server);
  a("#new-task").click();
  assert.ok(a("#entry-fields").hidden);
  typeTitle(a, "Buy food tomorrow at 5pm @K #Shopping list high");
  assert.equal(a(".entry-preview").children.length, 5);
  a("#task-expand").click();
  assert.equal(a("#entry-fields").hidden, false);
  assert.equal(a(".title-editor input[type=time]").value, "17:00");
  assert.equal(a("#task-priority").value, "High");
  select(a, "#task-priority", "Low");
  typeTitle(a, "Buy dog food tomorrow at 5pm @K #Shopping list high");
  a("#task-expand").click();
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  const item = server.data.board.tasks[0];
  assert.equal(item.title, "Buy dog food");
  assert.equal(item.assignee, id);
  assert.equal(item.categoryId, 8);
  assert.equal(item.priority, "Low");
  assert.equal(item.remind, "17:00");
  a(".task-title").click();
  assert.ok(a("#task-expand").hidden);
  assert.equal(a("#task").value, item.title);
});

test("Dutch quick entry, literal mode, clearing and ambiguous tags", async t => {
  const server = shared();
  server.data.members = ["a","b"].map(c => ({ id: c.repeat(8) + "-1111-4111-8111-111111111111", letter:"K", colour:"#126548" }));
  const a = await client(t, "a", server);
  a("#new-task").click();
  typeTitle(a, "Water geven elke zondag om 10:00 dringend");
  assert.equal(a(".repeat-line select").value, "week");
  assert.equal(new Date(a(".due-panel input[type=date]").value + "T12:00:00").getDay(), 0);
  assert.equal(a("#task-priority").value, "Urgent");
  typeTitle(a, "Water plants every 3 days");
  assert.equal(a(".interval input").value, "3");
  assert.equal(a(".due-panel input[type=time]").value, "");
  typeTitle(a, "Ask @K");
  assert.equal(a(".entry-preview").children.length, 0);
  typeTitle(a, "The Day After Tomorrow");
  a(".literal-entry").click();
  assert.equal(a(".due-panel input[type=date]").value, "");
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  assert.deepEqual(server.data.board.tasks[0].title, "The Day After Tomorrow");
});

test("calendar dates, ordinal rollover and midnight use local civil days", async t => {
  const a = await client(t, "a", shared());
  const win = a("#workspace").ownerDocument.defaultView;
  const parse = win.eval(read("quick-entry.js").split("const smartEntry =")[0] + "\nparseQuickEntry");
  const now = new Date(2028, 1, 28, 23, 55);
  const entry = text => parse(text, [], [], now);
  assert.equal(entry("Kentalis vragenlijst by tomorrow").title, "Kentalis vragenlijst");
  assert.equal(entry("Pay by next Friday").title, "Pay");
  assert.equal(entry("File by the 31st").title, "File");
  assert.equal(entry("Send BY tomorrow at 5pm urgent").title, "Send");
  assert.equal(entry("Stand by").title, "Stand by");
  assert.equal(entry("Call tmr").dueBy, "2028-02-29");
  assert.equal(entry("Bel overmorgen").dueBy, "2028-03-01");
  assert.equal(entry("Pay on the 31st").dueBy, "2028-03-31");
  assert.equal(entry("Call at 12am").remind, "00:00");
  assert.equal(entry("Call at 12pm").remind, "12:00");
  assert.equal(entry("Call at 25:00").title, "Call at 25:00");
  assert.equal(entry("Book #Unknown").title, "Book #Unknown");
});

test("hashtag categories and by tomorrow preserve the title and deadline", async t => {
  const server = shared();
  server.data.board.categories = [{ id: 8, name: "School forms" }];
  const a = await client(t, "a", server);
  a("#new-task").click();
  assert.equal(a(".entry-preview select"), null);
  typeTitle(a, "Kentalis vragenlijst by tomorrow #School forms");
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dueBy = [tomorrow.getFullYear(), String(tomorrow.getMonth()+1).padStart(2,"0"), String(tomorrow.getDate()).padStart(2,"0")].join("-");
  a("#task-expand").click();
  assert.equal(a("#entry-fields .task-category select").value, "8");
  a("#task-expand").click();
  a(".title-editor").requestSubmit();
  await until(() => !a(".title-editor"));
  const task = server.data.board.tasks[0];
  assert.equal(task.title, "Kentalis vragenlijst");
  assert.equal(task.dueBy, dueBy);
  assert.equal(task.categoryId, 8);
});

test("drag moves a whole branch, reorders children, promotes to a category and undoes", async t => {
  const server = shared();
  server.data.board.categories = [{id:1,name:"Home"},{id:2,name:"Work"}];
  server.data.board.tasks = [
    {id:1,title:"A",categoryId:1,done:false},
    {id:2,title:"B",categoryId:2,done:false},
    {id:3,title:"Child",parentId:1,done:false},
    {id:4,title:"Other",parentId:2,done:false}
  ];
  const a = await client(t, "a", server);
  const win = a("#tasks").ownerDocument.defaultView;
  const item = id => server.data.board.tasks.find(task => task.id === id);
  await win.commitDrop(1, {parentId:2,anchorId:4,after:false});
  assert.equal(item(1).parentId,2);
  assert.equal(item(1).categoryId,undefined);
  assert.equal(item(3).parentId,1);
  assert.equal(item(1).childPosition,0);
  assert.equal(a("#branch-2").hidden,false);
  await win.commitDrop(1, {parentId:2,anchorId:4,after:true});
  assert.equal(item(1).childPosition,1);
  assert.equal(a("#branch-2 li").dataset.id,"4");
  await win.commitDrop(1, {categoryId:1});
  assert.equal(item(1).categoryId,1);
  assert.equal(item(1).childPosition,undefined);
  assert.equal(item(3).parentId,1);
  a("#undo").click();
  await until(() => a("#undo-bar").hidden);
  assert.equal(item(1).parentId,2);
  assert.equal(item(1).childPosition,1);
});

test("drag rejects cycles, excessive nesting and a concurrent move, while preserving new tasks", async t => {
  const server = shared();
  server.data.board.tasks = [
    {id:1,title:"A",done:false}, {id:2,title:"B",parentId:1,done:false},
    {id:3,title:"C",parentId:2,done:false}, {id:4,title:"D",done:false}
  ];
  const a = await client(t, "a", server);
  const win = a("#tasks").ownerDocument.defaultView;
  assert.equal(win.fitsBranch(server.data.board.tasks,1,2),false);
  assert.equal(win.fitsBranch(server.data.board.tasks,4,3),false);
  assert.equal(win.fitsBranch(server.data.board.tasks,1,4),false);
  server.data.board.tasks.push({id:5,title:"New",done:false});
  server.data.revision++;
  await win.commitDrop(4, {categoryId:0,anchorId:1,after:false});
  assert.equal(server.data.board.tasks.length,5);
  assert.equal(a("#tasks li").dataset.id,"4");
  const task = server.data.board.tasks.find(item => item.id === 4);
  delete task.position;
  task.parentId = 1;
  server.data.revision++;
  await win.commitDrop(4, {parentId:2});
  assert.equal(server.writes,1);
  assert.equal(a("#retry").hidden,false);
});

test("family calendar shares a weekly series, merges task additions and keeps Personal separate", async t => {
  const server = shared();
  const a = await client(t, "a", server);
  const b = await client(t, "b", server);
  assert.equal(a("#calendar-category").hidden, false);
  a("#add-block").click();
  a("#block-title").value = "Swimming";
  a('#block-colour button[value="3"]').click();
  a("#block-start").value = "2026-03-23";
  a("#block-start").onchange();
  a("#block-repeat").value = "week";
  a("#block-repeat").onchange();
  a("#block-days button:nth-child(3)").click();
  a("#block-every").value = 2;
  a("#block-end").value = "2026-04-08";
  a("#from-minute").value = 5;
  a("#to-hour").value = 9;
  a("#to-minute").value = 5;
  a("#block-form").requestSubmit();
  assert.ok(a("#block-error").textContent);
  a("#to-minute").value = 10;
  a("#block-form").requestSubmit();
  await until(() => !a("#block-dialog").open);
  add(b, "Pack towels");
  b("#blocks-fold").click();
  await until(() => b("#block-list .block-row"));
  assert.equal(server.data.board.tasks.length, 1);
  const [block] = server.data.board.blocks;
  assert.equal(block.to - block.from, 5);
  assert.equal(block.colorId,"3");
  assert.deepEqual(block.weekdays, [0,2]);
  const win = a("#calendar").ownerDocument.defaultView;
  a("#open-schedule").click();
  for (const [date, count] of [["2026-03-22",0], ["2026-03-23",1], ["2026-03-25",1],
    ["2026-03-30",0], ["2026-04-06",1], ["2026-04-08",1], ["2026-04-20",0]]) {
    win.selectDay(date);
    assert.equal(Number(Boolean(a(".time-block"))), count, date);
  }
  a("#personal-list").click();
  await until(() => a("#list-title").textContent === "Personal");
  assert.ok(a("#calendar-category").hidden);
  a("#view-toggle").click();
  assert.equal(a("#calendar-modes").hidden, false);
  a("#schedule-mode").click();
  assert.ok(a(".schedule-column"));
  assert.equal(a(".time-block"), null);
});

test("calendar shows reminders and linked tasks, prevents stale edits, and deletes the whole series", async t => {
  const server = shared();
  server.data.board.tasks = [
    { id: 1, title: "Lunch", dueBy: "2028-02-29", remind: "12:05", done: false },
    { id: 2, title: "Pay bill", dueBy: "2028-02-29", done: false },
    { id: 3, title: "Trip", dueBy: "2028-03-01", remind: "18:00", early: true, done: false }
  ];
  const a = await client(t, "a", server);
  a("#open-schedule").click();
  const win = a("#calendar").ownerDocument.defaultView;
  win.selectDay("2028-01-31");
  a("#new-task").click();
  a("#block-task").value = 1;
  a("#block-task").onchange();
  a("#block-repeat").value = "month";
  a("#block-repeat").onchange();
  a("#block-end").value = "2028-03-31";
  a("#from-hour").value = 12;
  a("#to-hour").value = 13;
  a("#block-form").requestSubmit();
  await until(() => a(".time-block"));
  win.selectDay("2028-02-29");
  assert.equal(a(".all-day").textContent, "Pay bill");
  assert.match(a(".reminder-line").textContent, /12:05 Lunch/);
  assert.ok(a('.reminder-line[title="18:00 Trip"]'));
  assert.equal(a(".time-block").style.width, "50%");
  a("#month-mode").click();
  assert.match(a("#agenda .block-row").textContent, /Lunch/);
  const b = await client(t, "b", server);
  b("#blocks-fold").click();
  b("#block-list .block-row").click();
  a("#agenda .block-row").click();
  assert.equal(a("#block-scope").value,"one");
  select(a,"#block-scope","all");
  a("#to-minute").value = 15;
  a("#block-form").requestSubmit();
  await until(() => !a("#block-dialog").open);
  b("#block-delete").click();
  await until(() => b("#block-error").textContent);
  assert.equal(server.data.board.blocks[0].to, 795);
  a("#agenda .block-row").click();
  select(a,"#block-scope","all");
  a("#block-delete").click();
  await until(() => !a("#block-dialog").open);
  assert.equal(server.data.board.blocks.length, 0);
  assert.equal(server.data.board.tasks.length, 3);
  assert.equal(a("#calendar-category").hidden, false);
});

test("Google events split at local midnight and all-day end dates are exclusive",async t=>{
  const a=await client(t,"a",shared());
  const win=a("#calendar").ownerDocument.defaultView;
  const days=win.googleSegments([
    {title:"Night",start:"2026-03-28T23:15:00",end:"2026-03-29T04:05:00"},
    {title:"Holiday",start:"2026-03-29",end:"2026-03-31"}
  ],"2026-03-28","2026-04-01");
  assert.equal(days.get("2026-03-28")[0].from,1395);
  assert.equal(days.get("2026-03-28")[0].to,1440);
  assert.equal(days.get("2026-03-29").find(e=>e.title==="Night").to,245);
  assert.equal(days.get("2026-03-30")[0].allDay,true);
  assert.equal(days.has("2026-03-31"),false);
});

test("Personal and Family default to their own Google destinations without duplicating local blocks",async t=>{
  const server=shared();
  const created=[];
  server.google=args=>{
    if (args.action==="create") {
      created.push(args);
      return {created:true};
    }
    return {events:[],destination:{name:"Calendar",key:args.family?"shared":"mine"}};
  };
  const a=await client(t,"a",server);
  for(const scope of ["shared","mine"]){
    if (scope==="mine"){
      a("#personal-list").click();
      await until(()=>a("#list-title").textContent==="Personal");
    }
    a("#view-toggle").click();
    a("#schedule-mode").click();
    a("#new-task").click();
    await until(()=>a("#block-calendar").value===scope);
    a("#block-title").value="Appointment";
    a("#block-form").requestSubmit();
    await until(()=>!a("#block-dialog").open);
    assert.equal(created.at(-1).key,scope);
    assert.equal(created.at(-1).family,scope==="shared"?"shared":null);
  }
  assert.equal(created.length,2);
  assert.equal(server.writes,0);
  assert.equal(server.private.a.revision,0);
});

test("Calendar only loads Google events on expansion, searches loaded items and drops them on collapse", async t => {
  const server = shared();
  const requests = [];
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate()+1);
  const date = [tomorrow.getFullYear(), String(tomorrow.getMonth()+1).padStart(2,"0"), String(tomorrow.getDate()).padStart(2,"0")].join("-");
  server.google = args => {
    requests.push(args);
    const title = args.family ? "Family" : "Personal";
    const events = Array.from({length:7},(_,i)=>({
      start:date+"T10:00:00",end:date+"T11:00:00",title:title+" outing "+i
    }));
    return {destination:{name:title,key:title},events:args.action==="events"?events:[]};
  };
  const a = await client(t,"a",server);
  const eventCalls = () => requests.filter(r=>r.action==="events");
  for (const scope of ["Family","Personal"]) {
    if (scope==="Personal") {
      a("#personal-list").click();
      await until(()=>a("#list-title").textContent==="Personal" && !a("#calendar-category").hidden);
    }
    const before = scope==="Family"?0:1;
    assert.equal(a("#blocks-fold").getAttribute("aria-expanded"),"false");
    assert.equal(a("#block-list").hidden,true);
    const search = a("#search");
    search.closest(".task-search").scrollIntoView = () => {}; // jsdom has no layout.
    const type = value => {
      search.value=value;
      search.dispatchEvent(new search.ownerDocument.defaultView.Event("input"));
    };
    type("outing");
    type("");
    assert.equal(eventCalls().length,before);
    a("#blocks-fold").click();
    await until(()=>a("#block-list .google-event"));
    assert.equal(eventCalls()[before].family,scope==="Family"?"shared":null);
    assert.ok(a("#block-list").textContent.includes(scope+" outing 0"));
    assert.ok(!a("#block-list").textContent.includes("outing 6"));
    a("#block-list .quiet-button").click();
    assert.ok(a("#block-list").textContent.includes("outing 6"));
    type("outing 6");
    assert.equal(a("#block-list .google-event").firstChild.textContent,scope+" outing 6");
    a("#blocks-fold").click();
    type("");
    assert.equal(a("#block-list").childElementCount,0);
    assert.equal(eventCalls().length,before+1);
  }
});

test("Closing Calendar aborts an in-flight load and ignores a late response",async t=>{
  const server=shared();
  let signal,finish;
  server.google=(args,id,requestSignal)=>{
    if(args.action!=="events") return {destination:null};
    signal=requestSignal;
    return new Promise(resolve=>{finish=resolve;});
  };
  const a=await client(t,"a",server);
  a("#blocks-fold").click();
  await until(()=>signal);
  a("#blocks-fold").click();
  assert.ok(signal.aborted);
  finish({events:[{title:"Late",start:"2099-01-01",end:"2099-01-02"}]});
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(a("#block-list").childElementCount,0);
  assert.equal(a("#blocks-fold").getAttribute("aria-expanded"),"false");
});

test("Google list edits use inclusive all-day dates, confirm deletion and refresh only the open list",async t=>{
  const server=shared(), changes=[];
  const item={start:"2099-01-01",end:"2099-01-04",title:"Holiday",edit:{key:"home",etag:"A",id:"event"}};
  server.google=args=>{
    if (args.action==="events") return {destination:{key:"home"},events:changes.length<2?[item]:[]};
    if (args.action==="target") return {destination:null};
    changes.push(args);
    return {changed:true};
  };
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  a("#blocks-fold").click();
  await until(()=>a(".google-event"));
  a(".google-event").click();
  assert.equal(a("#google-event-end").value,"2099-01-03");
  assert.equal(a("#google-event-from").hidden,true);
  assert.equal(a("#google-event-from-hour").disabled,true);
  a("#google-event-end").value="2099-01-05";
  a("#google-editor").requestSubmit();
  await until(()=>!a("#google-detail").open && a(".google-event"));
  assert.equal(changes[0].event.end,"2099-01-06");
  assert.equal(changes[0].action,"update");
  assert.equal(changes[0].family,"shared");
  a(".google-event").click();
  win.confirm=()=>false;
  a("#google-event-delete").click();
  assert.equal(changes.length,1);
  win.confirm=()=>true;
  a("#google-event-delete").click();
  await until(()=>!a("#google-detail").open && !a(".google-event"));
  assert.equal(changes[1].action,"delete");
  assert.equal(server.writes,0);
});

test("Google editor uses full overnight times from the grid and hides controls for read-only rows",async t=>{
  const a=await client(t,"a",shared());
  const win=a("#calendar").ownerDocument.defaultView;
  const days=win.googleSegments([{title:"Night",start:"2027-01-01T23:45:00",end:"2027-01-02T03:30:00",
    edit:{id:"night",key:"key",etag:"etag",recurring:true}}],"2027-01-02","2027-01-03");
  win.googleDetail(days.get("2027-01-02")[0]);
  assert.equal(a("#google-event-start").value,"2027-01-01");
  assert.equal(a("#google-event-from-hour").value,"23");
  assert.equal(a("#google-event-from-minute").value,"45");
  assert.equal(a("#google-event-to-hour").value,"3");
  assert.equal(a("#google-event-to-minute").value,"30");
  assert.match(a("#google-event-note").textContent,/occurrence/);
  a("#google-event-cancel").click();
  win.googleDetail({title:"Busy",allDay:true,start:"2027-01-01",end:"2027-01-02"});
  assert.ok(a("#google-event-save").hidden && a("#google-event-delete").hidden);
});

test("Google timed events use device time, all-day dates stay fixed across zones",async t=>{
  const a=await client(t,"a",shared());
  const win=a("#calendar").ownerDocument.defaultView;
  const previous=process.env.TZ;
  try {
    for (const [zone,key,minute] of [
      ["UTC","2026-03-29",5],
      ["Europe/Amsterdam","2026-03-29",65],
      ["America/New_York","2026-03-28",1205],
      ["Asia/Kathmandu","2026-03-29",350],
      ["Pacific/Auckland","2026-03-29",785],
      ["Pacific/Kiritimati","2026-03-29",845]
    ]) {
      process.env.TZ=zone;
      const days=win.googleSegments([
        {title:"Call",start:"2026-03-29T00:05:00Z",end:"2026-03-29T00:45:00Z"},
        {title:"Holiday",start:"2026-03-29",end:"2026-03-30"}
      ],"2026-03-28","2026-03-31");
      const call=days.get(key).find(e=>e.title==="Call");
      assert.equal(call.from,minute,zone);
      assert.ok(days.get("2026-03-29").some(e=>e.allDay),zone);
      assert.equal(days.has("2026-03-30"),false);
      const time=String(Math.floor(minute/60)).padStart(2,"0")+":"+String(minute%60).padStart(2,"0");
      assert.equal(win.calendarInstant(key,time).toISOString(),"2026-03-29T00:05:00.000Z",zone);
    }
  } finally {
    if (previous===undefined) delete process.env.TZ;
    else process.env.TZ=previous;
  }
});

test("Amsterdam edits reject skipped times and preserve the second autumn hour",async t=>{
  const previous=process.env.TZ;
  process.env.TZ="Europe/Amsterdam";
  t.after(()=>{ if (previous===undefined) delete process.env.TZ; else process.env.TZ=previous; });
  const server=shared(), changes=[];
  server.google=args=>{
    if(args.action==="update") changes.push(args.event);
    return {};
  };
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  const edit={key:"home",id:"night",etag:"tag"};
  win.googleDetail({title:"Night",edit,start:"2026-03-29T00:30:00Z",end:"2026-03-29T02:00:00Z"});
  select(a,"#google-event-from-hour","2");
  a("#google-editor").requestSubmit();
  assert.match(a("#google-event-error").textContent,/doesn’t exist/);
  assert.equal(changes.length,0);
  a("#google-event-cancel").click();
  win.googleDetail({title:"Night",edit,start:"2026-10-25T01:30:25Z",end:"2026-10-25T02:00:00Z"});
  select(a,"#google-event-to-minute","30");
  a("#google-editor").requestSubmit();
  await until(()=>changes.length);
  assert.equal(changes[0].start,"2026-10-25T01:30:25.000Z");
  assert.equal(changes[0].end,"2026-10-25T02:30:00.000Z");
  const original=new Date("2026-10-25T01:30:00Z");
  assert.equal(win.calendarInstant("2026-10-25","02:40",original).toISOString(),"2026-10-25T01:40:00.000Z");
  const overlap=win.googleSegments([{title:"Night",start:"2026-10-25T00:50:00Z",end:"2026-10-25T01:10:00Z"}],
    "2026-10-25","2026-10-26").get("2026-10-25")[0];
  assert.equal(overlap.to-overlap.from,20);
  assert.equal(overlap.timeLabel,"02:50 UTC+02:00 – 02:10 UTC+01:00");
});

test("Google colour-only edits use the selected colour, then return to calendar default",async t=>{
  const server=shared(), changes=[];
  server.google=args=>{
    if(args.action==="update") changes.push(args.event);
    return {};
  };
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  for (const [before,after] of [["1","9"],["9",""]]) {
    win.googleDetail({title:"Yoga",colorId:before,start:"2027-01-01T10:00:00",end:"2027-01-01T11:00:00",
      edit:{key:"shared",id:"evt",etag:"v1"}});
    assert.equal(a('#google-event-colour [aria-pressed=true]').value,before);
    a('#google-event-colour button[value="'+after+'"]').click();
    a("#google-editor").requestSubmit();
    await until(()=>!a("#google-detail").open);
    assert.deepEqual(changes.at(-1),{id:"evt",etag:"v1",colorId:after || null});
  }
});

test("Schedule starts compact, switches density across lists and keeps Today and overlapping events usable",async t=>{
  const server=shared();
  const a=await client(t,"a",server);
  const win=a("#schedule").ownerDocument.defaultView;
  a("#open-schedule").click();
  assert.ok(a("#schedule").classList.contains("compact"));
  assert.equal(a("#schedule-density").getAttribute("aria-label"),"Expand calendar");
  const short=[{from:540,to:545},{from:555,to:565},{from:570,to:600}];
  win.assignLanes(short);
  assert.deepEqual(short.map(e=>e.lane),[0,1,0]);
  a("#schedule-next").click();
  a("#schedule-today").click();
  assert.equal(a("#schedule-head [aria-current]").getAttribute("aria-current"),"date");
  assert.equal(a("#schedule-today text").textContent,String(new Date().getDate()));
  a("#schedule-density").click();
  assert.equal(a("#schedule").classList.contains("compact"),false);
  assert.equal(a("#schedule-density").title,"Compact calendar");
  assert.equal(win.localStorage.getItem("tree-do-schedule-density"),"expanded");
  win.assignLanes(short);
  assert.deepEqual(short.map(e=>e.lane),[0,0,0]);
  a("#personal-list").click();
  await until(()=>a("#list-title").textContent==="Personal");
  a("#view-toggle").click();
  a("#schedule-mode").click();
  assert.equal(a("#schedule-density").title,"Compact calendar");
  a("#schedule-density").click();
  assert.ok(a("#schedule").classList.contains("compact"));
  assert.equal(server.writes,0);
});

test("List search opens on demand, clears on close and keeps Done accessible",async t=>{
  const server=shared();
  server.data.board.tasks=[
    {id:1,title:"Milk",done:false},
    {id:2,title:"Bread",done:true}
  ];
  const a=await client(t,"a",server);
  const win=a("#workspace").ownerDocument.defaultView;
  const search=a("#search");
  search.closest(".task-search").scrollIntoView=()=>{};
  const key=(target,key)=>target.dispatchEvent(new win.KeyboardEvent("keydown",{key,bubbles:true}));
  assert.equal(a("#search-field").hidden,true);
  assert.equal(a("#completed-toggle").hidden,false);
  a("#search-toggle").click();
  assert.equal(win.document.activeElement,search);
  search.value="Bread";
  search.dispatchEvent(new win.Event("input"));
  assert.equal(a('li[data-id="1"]').hidden,true);
  assert.equal(a('li[data-id="2"]').hidden,false);
  a("#search-toggle").click();
  assert.equal(search.value,"");
  assert.equal(a('li[data-id="1"]').hidden,false);
  assert.equal(a("#search-field").hidden,true);
  a("#view-toggle").click();
  assert.equal(a("#search-toggle").hidden,true);
  key(win.document.body,"/");
  assert.equal(a("#calendar").hidden,true);
  assert.equal(win.document.activeElement,search);
  key(search,"Escape");
  assert.equal(a("#search-field").hidden,true);
  assert.equal(win.document.activeElement,a("#search-toggle"));
  for (const id of ["personal","day"]) {
    a("#search-toggle").click();
    a("#"+id+"-list").click();
    await until(()=>a("#"+id+"-list").getAttribute("aria-pressed")==="true");
    assert.equal(a("#search-field").hidden,true);
    assert.equal(a("#search-toggle").hidden,false);
  }
});

test("rapid Family checks save in order before the latest navigation runs", async t => {
  const server = shared();
  server.data.board.tasks = [1,2].map(id => ({id, title:"Task " + id, done:false}));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  server.barrier = () => gate;
  const a = await client(t, "a", server);
  a('[data-id="1"] .task-check').click();
  a('[data-id="2"] .task-check').click();
  a('[data-id="2"] .task-check').click();
  assert.equal(a('[data-id="2"] .task-check').getAttribute("aria-busy"), "true");
  a("#personal-list").click();
  a("#day-list").click();
  release();
  await until(() => a("#list-title").textContent === "For Me");
  assert.equal(server.writes, 2);
  assert.ok(server.data.board.tasks.every(item => item.done));
  a("#personal-list").click();
  a("#family-list").click();
  await until(() => a("#list-title").textContent === "Shared");
  assert.ok(a("#filters #completed-toggle"));
  a("#completed-toggle").click();
  assert.equal(a('[data-id="1"]').hidden, false);
});

test("unchanged calendar refresh retains events and focus, an empty reply removes events",async t=>{
  const server = shared();
  const a = await client(t,"a",server);
  const win = a("#schedule").ownerDocument.defaultView;
  const today = win.dayKey(new Date());
  let result = {events:[{start:today+"T09:00:00",end:today+"T10:00:00",title:"Meeting"}]};
  let calls = 0;
  server.google = () => { calls++; return result; };
  a("#open-schedule").click();
  await until(() => a(".google-block"));
  const event = a(".google-block");
  event.focus();
  win.reloadGoogle();
  assert.equal(a(".google-block"),event);
  await until(() => calls >= 2);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(win.document.activeElement,event);
  result = {events:[]};
  win.reloadGoogle();
  await until(() => !a(".google-block"));
});

test("one local exception and a later split retain earlier dates and independent alerts",async t=>{
  const server=shared();
  server.data.board.blocks=[{id:1,title:"Walk",start:"2027-01-01",end:"2027-01-31",from:540,to:600,repeat:"day",every:1,weekdays:[]}];
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  a("#open-schedule").click();
  win.selectDay("2027-01-03");
  a(".time-block").click();
  select(a,"#block-scope","one");
  a("#block-location").value="Park";
  select(a,"#block-alerts select","custom");
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  const blocks=()=>server.data.board.blocks;
  assert.equal(blocks()[1].location,"Park");
  assert.equal(blocks()[1].alerts[0],10);
  assert.equal(win.occursOn(blocks()[0],"2027-01-03"),false);
  win.selectDay("2027-01-06");
  a(".time-block").click();
  select(a,"#block-scope","future");
  a("#block-title").value="Run";
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  assert.equal(blocks()[0].end,"2027-01-05");
  assert.equal(blocks()[2].start,"2027-01-06");
  assert.equal(blocks()[2].title,"Run");
});

test("Google recurrence editor uses the parent dates and sends only requested changes",async t=>{
  const server=shared();
  let payload;
  server.google=args=>{
    if(args.action==="series")return {etag:"m",recurrence:["RRULE:FREQ=DAILY"],start:{date:"2027-01-01"},end:{date:"2027-01-02"}};
    if(args.action==="update")payload=args.event;
    return {};
  };
  const a=await client(t,"a",server);
  a("#calendar").ownerDocument.defaultView.googleDetail({title:"Trip",allDay:true,start:"2027-02-01",end:"2027-02-02",
    edit:{key:"main",id:"child",etag:"c",recurring:true}});
  select(a,"#google-event-scope","all");
  await until(()=>a("#google-event-start").value==="2027-01-01");
  select(a,"#google-event-repeat","DAILY");
  a("#google-event-every").value=2;
  a("#google-event-location").value="London";
  a("#google-editor").requestSubmit();
  await until(()=>payload);
  assert.deepEqual(payload,{id:"child",etag:"c",scope:"all",seriesTag:"m",rule:"RRULE:FREQ=DAILY;INTERVAL=2",
    zone:Intl.DateTimeFormat().resolvedOptions().timeZone,location:"London"});
});

test("event clocks share options, retain off-grid minutes and save midnight on the following day", async t=>{
  const server=shared(), changes=[];
  server.google=args=>{
    if (args.action==="update") changes.push(args.event);
    return {};
  };
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  const edit={key:"home",id:"night",etag:"tag"};
  const open=(start,end)=>win.googleDetail({title:"Night",edit,start,end});
  const options=id=>Array.from(a("#"+id).options,o=>o.textContent);
  open("2027-01-03T09:07:00","2027-01-03T10:13:00");
  assert.equal(a("#google-event-from-minute").value,"7");
  assert.equal(a("#google-event-to-minute").value,"13");
  select(a,"#google-event-to-hour","24");
  assert.equal(a("#google-event-to-minute").disabled,true);
  a("#google-editor").requestSubmit();
  await until(()=>changes.length);
  assert.equal(changes[0].start,new Date("2027-01-03T09:07:00").toISOString());
  assert.equal(changes[0].end,new Date("2027-01-04T00:00:00").toISOString());
  open("2027-01-03T09:00:00","2027-01-04T00:00:00");
  for (const field of ["from-hour","from-minute","to-hour","to-minute"]) {
    assert.deepEqual(options("google-event-"+field),options(field));
  }
  assert.equal(a("#google-event-end").value,"2027-01-03");
  assert.equal(a("#google-event-to-hour").value,"24");
  a("#google-event-title").value="New name";
  a("#google-editor").requestSubmit();
  await until(()=>changes.length===2);
  assert.equal(changes[1].start,undefined);
  assert.equal(changes[1].end,undefined);
  open("2027-01-03T21:00:00","2027-01-04T03:00:00");
  select(a,"#google-event-from-hour","22");
  assert.equal(a("#google-event-to-hour").value,"3");
  a("#google-event-close").click();
  open("2027-01-03T09:00:00","2027-01-03T10:00:00");
  select(a,"#google-event-from-hour","12");
  assert.equal(a("#google-event-to-hour").value,"13");
});

test("repeating all-day blocks span the last start date and edits use the original occurrence",async t=>{
  const server=shared();
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  a("#open-schedule").click();
  win.selectDay("2027-03-26");
  a("#new-task").click();
  a("#block-title").value="Weekend";
  a("#block-all-day").click();
  assert.ok(a("#from").hidden && a("#to").hidden);
  a("#block-finish").value="2027-03-28";
  select(a,"#block-repeat","week");
  a("#block-end").value="2027-04-02";
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  assert.equal(server.data.board.blocks[0].spanDays,2);
  for(const date of ["2027-03-26","2027-03-27","2027-03-28","2027-04-02","2027-04-03","2027-04-04"]){
    win.selectDay(date);
    assert.equal(a("#schedule-head .all-day").textContent,"Weekend");
    assert.equal(a(".time-block"),null);
  }
  win.selectDay("2027-04-05");
  assert.equal(a("#schedule-head .all-day"),null);
  win.selectDay("2027-04-03");
  a("#schedule-head .all-day").click();
  assert.equal(a("#block-start").value,"2027-04-02");
  assert.equal(a("#block-finish").value,"2027-04-04");
  a("#block-title").value="Trip";
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  assert.equal(server.data.board.blocks[0].except[0],"2027-04-02");
  assert.equal(a("#schedule-head .all-day").textContent,"Trip");
  a("#month-mode").click();
  win.selectDay("2027-03-28");
  assert.match(a("#agenda .block-row").textContent,/Weekend.*All day/);
  win.selectDay("2027-04-04");
  a("#agenda .block-row").click();
  assert.equal(a("#block-start").value,"2027-04-02");
  assert.equal(a("#block-all-day").checked,true);
});

test("overnight blocks clip to day boundaries without a phantom midnight entry",async t=>{
  const server=shared();
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  a("#open-schedule").click();
  win.selectDay("2027-03-27");
  a("#new-task").click();
  a("#block-title").value="Night";
  a("#block-finish").value="2027-03-29";
  select(a,"#from-hour","22");
  select(a,"#to-hour","2");
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  const hours=day=>win.blocksOn(day).map(b=>b.from+"-"+b.to).join();
  assert.equal(hours("2027-03-27"),"1320-1440");
  assert.equal(hours("2027-03-28"),"0-1440");
  assert.equal(hours("2027-03-29"),"0-120");
  win.selectDay("2027-03-28");
  a(".time-block").click();
  assert.equal(a("#block-start").value,"2027-03-27");
  assert.equal(a("#block-finish").value,"2027-03-29");
  select(a,"#to-hour","0");
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  assert.equal(hours("2027-03-29"),"");
});

test("Google all-day creation and timed conversion preserve the selected calendar days",async t=>{
  const server=shared(), changes=[];
  server.google=args=>{
    if(["create","update"].includes(args.action)) changes.push(args.event);
    return {destination:{key:"mine",name:"Shared"},events:[]};
  };
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  a("#open-schedule").click();
  win.selectDay("2027-03-27");
  a("#new-task").click();
  await until(()=>a("#block-calendar").value==="mine");
  a("#block-title").value="Holiday";
  a("#block-all-day").click();
  a("#block-finish").value="2027-03-29";
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  assert.equal(changes[0].allDay,true);
  assert.equal(changes[0].lastDate,"2027-03-29");
  const edit={key:"mine",id:"event",etag:"etag"};
  win.googleDetail({title:"Holiday",edit,allDay:true,start:"2027-03-27",end:"2027-03-30"});
  a("#google-event-all-day").click();
  assert.equal(a("#google-event-from").hidden,false);
  a("#google-editor").requestSubmit();
  await until(()=>!a("#google-detail").open);
  assert.equal(changes[1].allDay,false);
  assert.equal(changes[1].end,new Date("2027-03-29T10:00:00").toISOString());
  win.googleDetail({title:"Holiday",edit,start:"2027-03-27T09:00:00",end:"2027-03-29T10:00:00"});
  a("#google-event-all-day").click();
  a("#google-editor").requestSubmit();
  await until(()=>!a("#google-detail").open);
  assert.equal(changes[2].allDay,true);
  assert.equal(changes[2].end,"2027-03-30");
});

test("Personal colour columns group local and Google events and keep unmatched reminders",async t=>{
  const server=shared(), day="2027-03-26";
  server.private.a={revision:0,board:server.data.board};
  server.data.board.blocks=[{id:1,title:"Blue",start:day,end:day,repeat:"",every:1,weekdays:[],from:540,to:600,colorId:"9"}];
  server.data.board.tasks=[{id:1,title:"Task",dueBy:day,remind:"09:00",done:false}];
  server.google=()=>({destination:{key:"mine"},events:[
    {title:"Green",start:day+"T09:00:00",end:day+"T10:00:00",colorId:"10"},
    {title:"Holiday",start:day,end:"2027-03-27",colorId:"2"}
  ]});
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  assert.ok(a("#colour-mode").hidden);
  a("#settings-toggle").click();
  a("#columns-toggle").click();
  function add(name,...keys) {
    a("#add-column").click();
    const row=a("#column-options section:last-child");
    row.querySelector("input").value=name;
    row.querySelector("input").dispatchEvent(new win.Event("input"));
    for (const id of keys) row.querySelector('button[value="'+id+'"]').click();
  }
  add("Blue","9","2");
  add("Green","10","2");
  await until(()=>server.columns.a?.[1]?.keys.length===2);
  await win.loadCalendarColumns();
  assert.equal(a('#column-options section button[value="2"]').getAttribute("aria-pressed"),"false");
  a("#personal-list").click();
  await until(()=>a("#list-title").textContent==="Personal");
  a("#view-toggle").click();
  win.selectDay(day);
  a("#colour-mode").click();
  await until(()=>a(".google-block"));
  assert.match(a('.schedule-column[aria-label="Blue"]').textContent,/Blue/);
  assert.match(a('.schedule-column[aria-label="Green"]').textContent,/Green/);
  assert.match(a('#schedule-head .colour-heading').parentElement.nextElementSibling.textContent,/Holiday/);
  assert.ok(a('.schedule-column[aria-label="Other"] .reminder-line'));
  a(".colour-heading").click();
  assert.equal(a('#block-colour button[aria-pressed=true]').value,"9");
  a("#block-dialog").close();
  a("#schedule-mode").click();
  assert.equal(a(".colour-heading"),null);
});

test("legacy categories import privately once and clearing them survives a fresh session",async t=>{
  const server=shared();
  server.legacy=[{name:"Private",keys:["2","9"]}];
  const a=await client(t,"a",server);
  await until(()=>server.columns.a?.length===1);
  assert.deepEqual(server.columns.a,server.legacy);
  assert.equal(server.columns.family,undefined);
  a("#settings-toggle").click();
  a("#column-options .quiet-button").click();
  await until(()=>server.columns.a?.length===0);
  const second=await client(t,"a",server);
  second("#settings-toggle").click();
  assert.equal(second("#column-options section"),null);
  assert.deepEqual(server.columns.a,[]);
});

test("stale category edits reload the latest account settings without overwriting them",async t=>{
  const server=shared();
  server.columns.a=[{name:"Original",keys:["9"]}];
  const a=await client(t,"a",server);
  a("#settings-toggle").click();
  await a("#calendar").ownerDocument.defaultView.loadCalendarColumns();
  server.columns.a=[{name:"New",keys:["10"]}];
  a('#column-options button[value="2"]').click();
  await until(()=>!a("#column-error").hidden);
  assert.equal(a("#column-options input").value,"New");
  assert.deepEqual(server.columns.a[0].keys,["10"]);
});

test("For Me uses non-overlapping weeks and loads personal and shared calendars on expansion",async t=>{
  const server=shared(), calls=[];
  const id="aaaaaaaa-1111-4111-8111-111111111111";
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  const today=win.dayKey(new Date()), tomorrow=win.shiftDate(today,1);
  const next=win.forMePeriods(today)[3].first;
  const sunday=win.forMePeriods("2027-01-03");
  assert.equal(sunday[3].first,"2027-01-05");
  assert.equal(sunday[3].until,"2027-01-11");
  const wed=win.forMePeriods("2027-01-06");
  assert.equal(wed[2].first,"2027-01-08");
  assert.equal(wed[2].until,"2027-01-11");
  server.data.members=[{id,letter:"A",colour:"#123456"}];
  server.data.board.tasks=[{id:1,title:"Milk",done:false,assignee:id,dueBy:tomorrow},
    {id:2,title:"Unclaimed",done:false,dueBy:tomorrow}];
  server.private.a.board.tasks=[{id:1,title:"Plan",done:false,dueBy:next}];
  const block={id:1,title:"Meeting",start:today,end:today,from:540,to:600,repeat:"",every:1,weekdays:[]};
  server.data.board.blocks=[block];
  server.private.a.board.blocks=[{...block,title:"Lunch",from:720,to:780}];
  server.google=args=>{
    calls.push(args);
    return {events:args.family ? [{title:"Trip",start:today,end:win.shiftDate(today,2),edit:{key:"home",id:"trip",etag:"tag"}}] :
      [{title:"Call",start:today+"T08:00:00",end:today+"T08:30:00"}]};
  };
  await myDay(a);
  await until(()=>a("#for-today ul").children.length===4);
  assert.equal(a("#list-title").textContent,"For Me");
  assert.equal(a("#for-today-items").hidden,false);
  for (const part of ["tomorrow","week","next"]) assert.ok(a("#for-"+part+"-items").hidden);
  assert.equal(calls.length,2);
  assert.match(a("#for-today ul").textContent,/Trip.*Call.*Meeting.*Lunch/);
  a("#for-tomorrow button").click();
  await until(()=>a("#for-tomorrow .block-row"));
  assert.equal(calls.length,4);
  assert.match(a("#for-tomorrow ul").textContent,/Milk.*Trip/);
  assert.doesNotMatch(a("#for-tomorrow ul").textContent,/Unclaimed/);
  a("#for-next button").click();
  assert.match(a("#for-next ul").textContent,/Plan/);
  a("#for-today li:nth-child(3) button").click();
  a("#block-title").value="Shared meeting";
  a("#block-form").requestSubmit();
  await until(()=>!a("#block-dialog").open);
  assert.equal(server.data.board.blocks[0].title,"Shared meeting");
  assert.equal(server.private.a.board.blocks[0].title,"Lunch");
  assert.equal(a("#for-tomorrow-items").hidden,false);
  a("#for-today .block-row").click();
  a("#google-event-title").value="Holiday";
  a("#google-editor").requestSubmit();
  await until(()=>calls.some(c=>c.action==="update"));
  assert.equal(calls.find(c=>c.action==="update").family,"shared");
});

test("People groups tasks by identity and events by the assigned calendar colour",async t=>{
  const server=shared(), day="2027-03-26";
  const child="bbbbbbbb-1111-4111-8111-111111111111";
  server.data.members=[{id:"aaaaaaaa-1111-4111-8111-111111111111",letter:"A",colorId:"9",colour:"#3f51b5"},
    {id:child,profile:true,name:"Kit",letter:"K",colorId:"2",colour:"#33b679"}];
  server.data.board.tasks=[{id:1,title:"Tidy",dueBy:day,remind:"09:00",assignee:child,done:false},
    {id:2,title:"Unclaimed",dueBy:day,done:false}];
  server.google=()=>({events:[{title:"Football",start:day+"T09:30:00",end:day+"T10:00:00",colorId:"2"}]});
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  a("#open-schedule").click();
  win.selectDay(day);
  assert.equal(a("#colour-mode").textContent,"People");
  a("#colour-mode").click();
  await until(()=>a(".google-block"));
  assert.ok(a('.schedule-column[aria-label="Kit"] .google-block'));
  assert.ok(a('.schedule-column[aria-label="Kit"] .reminder-line'));
  assert.ok(a('.schedule-column[aria-label="Unassigned"]'));
  a("#schedule-head .colour-heading").parentElement.nextElementSibling.querySelector("button").click();
  assert.equal(a('#block-colour button[aria-pressed=true]').value,"2");
  assert.equal(a('#block-colour button[aria-pressed=true]').textContent,"K");
  a('#block-colour button[value="9"]').click();
  select(a,"#block-task","1");
  assert.equal(a('#block-colour button[aria-pressed=true]').value,"2");
});

test("chores rotate to a person without a login on completion and undo restores the turn",async t=>{
  const server=shared();
  const ids=["a","b"].map(c=>c.repeat(8)+"-1111-4111-8111-111111111111");
  server.data.members=ids.map((id,i)=>({id,letter:i?"B":"A",colour:"#7986cb",profile:Boolean(i)}));
  const a=await client(t,"a",server);
  assert.equal(a("#chores .category-icon").textContent,"+");
  assert.equal(a("#chores .category-icon").getAttribute("aria-label"),"Add chore");
  a("#chores .category-icon").click();
  assert.equal(a("#task-dialog-title").textContent,"New chore");
  assert.equal(a(".title-editor .member-choices").textContent,"AB");
  assert.equal(a("#entry-fields").hidden,false);
  const win=a("#calendar").ownerDocument.defaultView;
  const today=win.dayKey(new Date());
  assert.equal(a(".title-editor .assignment-modes, .title-editor .task-category, .title-editor input[type=date]"),null);
  select(a,'.title-editor select[aria-label="Schedule"]',"week");
  a(".title-editor .member-choices button").click();
  assert.equal(a(".title-editor .member-choices button").dataset.turn,undefined);
  a(".title-editor .member-choices button:last-child").click();
  assert.equal(a(".title-editor .member-choices button").dataset.turn,"1");
  assert.equal(a(".title-editor .member-choices button:last-child").dataset.turn,"2");
  add(a,"Dishes");
  await until(()=>a("#chores .task-check"));
  assert.deepEqual(server.data.board.tasks[0].rotation,ids);
  assert.equal(server.data.board.tasks[0].assignee,ids[0]);
  a("#chores .task-check").click();
  await until(()=>!a("#undo-bar").hidden);
  assert.equal(server.data.board.tasks[0].assignee,ids[1]);
  assert.equal(server.data.board.tasks[0].dueBy,win.shiftDate(today,7));
  a("#undo").click();
  await until(()=>a("#undo-bar").hidden);
  assert.equal(server.data.board.tasks[0].assignee,ids[0]);
  assert.equal(server.data.board.tasks[0].dueBy,today);
});

test("For Me switches to a child's shared assignments and can add a family task on their behalf",async t=>{
  const server=shared();
  const child="bbbbbbbb-1111-4111-8111-111111111111";
  server.data.members=[{id:"aaaaaaaa-1111-4111-8111-111111111111",letter:"A",colorId:"9",colour:"#3f51b5"},
    {id:child,profile:true,name:"Kit",letter:"K",colorId:"2",colour:"#33b679"}];
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  const today=win.dayKey(new Date());
  server.data.board.tasks=[{id:1,title:"Tidy",dueBy:today,assignee:child,done:false}];
  server.private.a.board.tasks=[{id:1,title:"Private",dueBy:today,done:false}];
  server.google=args=>({events:[{title:args.family?"Football":"Private call",start:today,end:win.shiftDate(today,1),colorId:"2"}]});
  await myDay(a);
  await until(()=>a("#for-today .block-row"));
  assert.equal(a("#day-people").children.length,2);
  a("#day-people button:last-child").click();
  await until(()=>a("#for-today .block-row"));
  assert.match(a("#for-today").textContent,/Tidy.*Football/);
  assert.doesNotMatch(a("#for-today").textContent,/Private/);
  add(a,"Feed cat");
  await until(()=>server.data.board.tasks.length===2);
  assert.equal(server.data.board.tasks[1].assignee,child);
  assert.equal(server.private.a.board.tasks.length,1);
  a("#day-people button").click();
  assert.match(a("#for-today").textContent,/Private/);
  assert.doesNotMatch(a("#for-today").textContent,/Feed cat/);
});

test("For Me nests visible parents and groups siblings under one context label on a different day",async t=>{
  const server=shared();
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  const today=win.dayKey(new Date()),tomorrow=win.shiftDate(today,1);
  const next=win.forMePeriods(today)[3].first;
  const assignee="aaaaaaaa-1111-4111-8111-111111111111";
  server.private.a.board.tasks=[
    {id:2,parentId:1,title:"Pack boots",done:false,dueBy:today},
    {id:1,title:"Holiday",done:false,dueBy:today},
    {id:3,parentId:1,title:"Pack coat",done:false,dueBy:tomorrow},
    {id:4,parentId:1,title:"Pack hat",done:false,dueBy:tomorrow},
    {id:5,parentId:3,title:"Check pockets",done:false,dueBy:tomorrow},
    {id:6,title:"Booking",done:false,dueBy:next},
    {id:7,parentId:6,title:"Print tickets",done:false,dueBy:win.shiftDate(next,1)}
  ];
  server.data.board.tasks=[
    {id:1,title:"Family trip",done:false},
    {id:2,parentId:1,title:"Fuel",assignee,done:false,dueBy:today}
  ];
  await myDay(a);
  assert.ok(a('#for-today [data-scope=personal][data-id="1"] > .for-children > [data-id="2"]'));
  assert.equal(a("#for-today .for-parent").firstChild.textContent,"Family trip");
  assert.equal(a("#day-summary").textContent,"3 tasks for today");
  a("#for-tomorrow button").click();
  assert.equal(a("#for-tomorrow ul").children.length,1);
  assert.equal(a("#for-tomorrow .for-parent").firstChild.textContent,"Holiday");
  assert.equal(a("#for-tomorrow .for-parent button"),null);
  assert.equal(a("#for-tomorrow .for-children").children.length,2);
  assert.ok(a('#for-tomorrow [data-id="3"] .for-children [data-id="5"]'));
  a("#for-next button").click();
  assert.equal(a("#for-next ul").children.length,2);
  assert.equal(a("#for-next .for-parent").firstChild.textContent,"Booking");
  a("#search").value="boots";
  a("#search").dispatchEvent(new win.Event("input"));
  await until(()=>a("#result-count").textContent==="1");
  assert.equal(a("#for-today .for-parent").firstChild.textContent,"Holiday");
  a("#for-today .task-title").click();
  assert.equal(a("#task").value,"Pack boots");
});

test("month agenda combines calendars in time order and keeps the selected day focused",async t=>{
  const server=shared(), day="2028-02-29";
  server.data.board.blocks=[{id:1,title:"Lunch",start:day,end:day,repeat:"",every:1,weekdays:[],from:720,to:750}];
  server.google=()=>({events:[
    {title:"Dinner",start:day+"T18:00:00",end:day+"T19:00:00"},
    {title:"School",location:"Hall",start:day+"T08:00:00",end:day+"T09:00:00"},
    {title:"Birthday",start:day,end:"2028-03-01"}
  ]});
  const a=await client(t,"a",server);
  const doc=a("#calendar").ownerDocument;
  a("#view-toggle").click();
  doc.defaultView.selectDay(day);
  a('#days [aria-pressed=true]').focus();
  await until(()=>a("#agenda").textContent.includes("Dinner"));
  assert.match(a("#agenda").textContent,/Birthday.*School.*Hall.*Lunch.*Dinner/);
  assert.equal(doc.activeElement.dataset.date,day);
  a("#schedule-mode").click();
  assert.ok(a("#sort-order").closest("label").hidden);
  a("#month-mode").click();
  assert.equal(a("#sort-order").closest("label").hidden,false);
  a("#filter-toggle").click();
  a("#sort-order").focus();
  assert.equal(a("#filters").hidden,false);
  a("#new-task").focus();
  assert.ok(a("#filters").hidden);
});

test("For Me keeps local event focus as calendars load and only omits redundant due dates",async t=>{
  const server=shared();
  const a=await client(t,"a",server);
  const doc=a("#calendar").ownerDocument, win=doc.defaultView;
  const today=win.dayKey(new Date());
  server.private.a.board.tasks=[
    {id:1,title:"Errand",dueBy:today,remind:"12:30",done:false},
    {id:2,title:"Forgotten",dueBy:win.shiftDate(today,-1),done:false},
    {id:3,title:"Milk",dueBy:win.shiftDate(today,1),done:false}
  ];
  server.data.board.blocks=[{id:1,title:"Lunch",start:today,end:today,repeat:"",every:1,weekdays:[],from:720,to:750}];
  let resolve;
  const pending=new Promise(done=>{resolve=done;});
  server.google=args=>args.family ? pending : {events:[]};
  await myDay(a);
  await until(()=>a("#for-today .block-row"));
  const button=a("#for-today .block-row");
  button.focus();
  resolve({events:[{title:"Early",start:today+"T08:00:00",end:today+"T09:00:00"}]});
  await until(()=>a("#for-today ul").textContent.includes("Early"));
  assert.equal(doc.activeElement,button);
  assert.match(a("#for-today ul").textContent,/Overdue/);
  assert.match(a("#for-today ul").textContent,/12:30/);
  assert.doesNotMatch(a("#for-today ul").textContent,/Due today/);
  a("#for-tomorrow button").click();
  assert.equal(a("#for-tomorrow .due-label"),null);
  assert.match(a("#for-tomorrow ul").textContent,/Milk/);
});

test("profile initials use contrasting ink on light and dark calendar swatches",async t=>{
  const a=await client(t,"a",shared());
  const win=a("#calendar").ownerDocument.defaultView;
  assert.equal(win.initialInk("#7986cb"),"black");
  assert.equal(win.initialInk("#3f51b5"),"white");
});

test("notes survive sync and search, and can be removed without reverting a family edit",async t=>{
  const server=shared(), a=await client(t,"a",server);
  a("#new-task").click();
  assert.ok(a("#task-notes").closest(".entry-fields").hidden);
  a("#task-expand").click();
  a("#task-notes").value="  Crème fraîche\n<em>Two tubs</em>  ";
  add(a,"Groceries");
  await until(()=>a(".note-preview"));
  assert.equal(a(".note-preview").textContent,"Crème fraîche\n<em>Two tubs</em>");
  assert.equal(a(".note-preview em"),null);
  const b=await client(t,"b",server);
  b("#search").value="creme";
  b("#search").oninput();
  assert.equal(b("li[data-id]").hidden,false);
  b(".task-title").click();
  assert.equal(b("#task-notes").value,server.data.board.tasks[0].notes);
  a(".task-title").click();
  add(a,"Shopping");
  await until(()=>server.data.board.tasks[0].title==="Shopping");
  b("#task-notes").value="";
  b(".title-editor").requestSubmit();
  await until(()=>!b(".title-editor"));
  assert.equal(server.data.board.tasks[0].title,"Shopping");
  assert.equal(server.data.board.tasks[0].notes,undefined);
});

test("reschedule preserves reminders and recurrence, supports undo and custom dates",async t=>{
  const server=shared();
  const task={id:1,title:"Pay",done:false,repeat:"month",every:1,anchor:1,dueBy:"2027-01-01",remind:"10:30",notes:"Online"};
  server.data.board.tasks=[task];
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  const tomorrow=win.shiftDate(win.dayKey(new Date()),1);
  a(".task-options").click();
  a(".reschedule-task").click();
  a("#date-presets button").click();
  await until(()=>!a("#reschedule").open);
  assert.deepEqual(server.data.board.tasks[0],{...task,dueBy:tomorrow,anchor:Number(tomorrow.slice(-2))});
  a("#undo").click();
  await until(()=>server.data.board.tasks[0].dueBy===task.dueBy);
  a(".reschedule-task").click();
  a("#reschedule input").value="2028-02-29";
  a("#reschedule form").requestSubmit();
  await until(()=>server.data.board.tasks[0].anchor===29);
  assert.equal(server.data.board.tasks[0].dueBy,"2028-02-29");
});

test("calendar drop moves a complete overnight block and stages a recurring resize",async t=>{
  const server=shared(),day="2028-02-29";
  server.data.board.blocks=[
    {id:1,title:"Trip",start:day,end:day,spanDays:1,from:1380,to:60,repeat:"",every:1,weekdays:[]},
    {id:2,title:"Gym",start:day,end:"2028-03-15",from:540,to:600,repeat:"day",every:1,weekdays:[]}
  ];
  const a=await client(t,"a",server),win=a("#calendar").ownerDocument.defaultView;
  a("#open-schedule").click();
  win.selectDay("2028-03-01");
  const [trip,gym]=win.blocksOn("2028-03-01");
  const bounds=win.eventBounds({block:trip},"2028-03-01");
  assert.equal(bounds.start,-60);
  const range=win.eventRangeAt("2028-03-02",bounds.start+30,bounds.end+30);
  await win.commitCalendarDrop({block:trip},range);
  const moved=server.data.board.blocks[0];
  assert.equal(moved.start,"2028-03-01");
  assert.equal(moved.spanDays,1);
  assert.equal(moved.from,1410);
  assert.equal(moved.to,90);
  win.commitCalendarDrop({block:gym},win.eventRangeAt("2028-03-01",540,635));
  assert.equal(a("#block-scope").value,"one");
  assert.equal(a("#to-minute").value,"35");
  a("#block-form").requestSubmit();
  await until(()=>server.data.board.blocks.length===3);
  assert.equal(server.data.board.blocks[1].to,600);
  assert.equal(server.data.board.blocks[2].to,635);
});

test("Google drops patch only event dates with version checks and exclusive all-day ends",async t=>{
  const server=shared(), writes=[];
  server.google=args=>{if(args.action==="update") writes.push(args);return {events:[]};};
  const a=await client(t,"a",server),win=a("#calendar").ownerDocument.defaultView;
  const edit={id:"e",key:"home",etag:"v1"};
  await win.dropGoogleEvent({edit,allDay:true},win.eventRangeAt("2028-02-29",0,2880));
  assert.deepEqual(writes[0].event,{id:"e",etag:"v1",start:"2028-02-29",end:"2028-03-02"});
  assert.equal(writes[0].family,"shared");
  await win.dropGoogleEvent({edit,start:"2028-03-01T10:00:00",end:"2028-03-01T11:00:00"},win.eventRangeAt("2028-03-02",600,720));
  assert.equal(writes[1].event.end,new Date("2028-03-02T12:00:00").toISOString());
  await win.dropGoogleEvent({edit:{...edit,recurring:true},start:"2028-03-01T10:00:00",end:"2028-03-01T11:00:00"},win.eventRangeAt("2028-03-02",600,720));
  assert.equal(a("#google-event-start").value,"2028-03-02");
  assert.equal(a("#google-event-scope").value,"one");
  assert.equal(writes.length,2);
});

test("Holiday mode applies selected initials, preserves new tasks, and can be cancelled",async t=>{
  const server=shared(), kid="bbbbbbbb-1111-4111-8111-111111111111";
  server.data.owner=true;
  server.data.members=[{id:kid,profile:true,name:"Kit",letter:"K",colour:"#33b679"}];
  const a=await client(t,"a",server);
  a("#settings-toggle").click();
  await until(()=>a("#family-loading").hidden && !a("#family").hidden);
  a("#holiday-selected").click();
  a("#holiday-start").value="2096-02-01";
  a("#holiday-end").value="2096-02-29";
  a("#holiday-form").requestSubmit();
  assert.match(a("#holiday [role=alert]").textContent,/person/);
  const choice=a("#holiday-people button");
  assert.equal(choice.textContent,"K");
  choice.click();
  a("#holiday-reminders").click();
  server.data.board.tasks.push({id:14,title:"New task",done:false});
  server.data.revision++;
  a("#holiday-form").requestSubmit();
  await until(()=>server.data.board.holiday);
  assert.deepEqual(server.data.board.holiday.people,[kid]);
  assert.equal(server.data.board.holiday.reminders,false);
  assert.equal(server.data.board.holiday.chores,true);
  assert.equal(server.data.board.tasks[0].title,"New task");
  assert.match(a("#holiday-status").textContent,/29 Feb/);
  a("#holiday-stop").click();
  await until(()=>a("#holiday-status").textContent==="Off");
  assert.equal(server.data.board.holiday,null);
});

test("selected chores stay out of For Me and day-before reminders while personal tasks remain",async t=>{
  const server=shared(), me="aaaaaaaa-1111-4111-8111-111111111111";
  const a=await client(t,"a",server);
  const win=a("#calendar").ownerDocument.defaultView;
  const today=win.dayKey(new Date()),tomorrow=win.shiftDate(today,1);
  server.data.board.holiday={start:today,end:today,chores:true,reminders:false,people:[],zone:"UTC"};
  server.data.board.holidayChores=["1","2"];
  server.data.board.tasks=[
    {id:1,title:"Old chore",done:false,assignee:me,repeat:"day",every:1,anchor:1,dueBy:win.shiftDate(today,-1)},
    {id:2,title:"Morning chore",done:false,assignee:me,repeat:"day",every:1,anchor:1,dueBy:tomorrow,remind:"10:00",early:true}
  ];
  server.data.revision++;
  server.private.a.board.tasks=[{id:1,title:"Personal errand",done:false,dueBy:today}];
  await myDay(a);
  assert.match(a("#for-today ul").textContent,/Personal errand/);
  assert.doesNotMatch(a("#for-today ul").textContent,/chore/);
  a("#for-tomorrow button").click();
  assert.match(a("#for-tomorrow ul").textContent,/Morning chore/);
  a("#family-list").click();
  await until(()=>a("#list-title").textContent==="Shared");
  assert.equal(win.scheduleItems(today).tasks.length,0);
  assert.equal(win.scheduleItems(tomorrow).tasks.length,1);
  a("#settings-toggle").click();
  await until(()=>a("#holiday fieldset").disabled);
  assert.equal(a("#holiday footer").hidden,true);
});

test("chore dates stay on selected days while late intervals shift with completion",async t=>{
  const server=shared();
  server.data.board.categories=[{id:4,name:"Chores"}];
  const a=await client(t,"a",server),win=a("#calendar").ownerDocument.defaultView;
  function finish(fields,today,scope="family") {
    const chore={id:1,categoryId:4,repeat:"week",anchor:4,every:1,dueBy:"2027-01-04",...fields};
    win.advanceTask([chore],chore,scope,today);
    return chore;
  }
  assert.equal(finish({},"2027-01-05").dueBy,"2027-01-12");
  assert.equal(finish({},"2027-01-05","personal").dueBy,"2027-01-11");
  assert.equal(finish({repeat:"day",every:3},"2027-01-09").dueBy,"2027-01-12");
  const days=[1,3,5];
  assert.equal(finish({scheduleDays:days},"2027-01-05").dueBy,"2027-01-06");
  assert.equal(finish({scheduleDays:days},"2027-01-15").dueBy,"2027-01-18");
  const late=finish({repeat:"month"},"2027-01-31");
  assert.equal(late.dueBy,"2027-02-28");
  assert.equal(finish(late,late.dueBy).dueBy,"2027-03-31");
  assert.equal(finish({repeat:"month",scheduleDays:[1,15]},"2027-01-16").dueBy,"2027-02-01");
  assert.equal(finish({repeat:"month",scheduleDays:[31],dueBy:"2028-01-31"},"2028-02-01").dueBy,"2028-03-31");
});

test("chore weekday and month date picks round-trip and rotation reverts to one person",async t=>{
  const server=shared();
  const ids=["a","b"].map(c=>c.repeat(8)+"-1111-4111-8111-111111111111");
  server.data.members=ids.map((id,i)=>({id,letter:i?"B":"A",colour:"#7986cb"}));
  const a=await client(t,"a",server),win=a("#calendar").ownerDocument.defaultView;
  const choose=day=>a('.schedule-days button[value="'+day+'"]').click();
  a("#chores .category-icon").click();
  select(a,".repeat-line select","weekdays");
  add(a,"Dishes");
  assert.match(a(".title-editor [role=alert]").textContent,/Choose at least one day/);
  [5,1,3].forEach(choose);
  a(".title-editor .member-choices button").click();
  a(".title-editor .member-choices button:last-child").click();
  add(a,"Dishes");
  await until(()=>a("#chores .task-title"));
  const item=()=>server.data.board.tasks[0];
  assert.deepEqual(item().scheduleDays,[1,3,5]);
  assert.equal(item().dueBy,win.matchingDay("week",[1,3,5],win.dayKey(new Date())));
  assert.match(a("#chores .task-title").textContent,/Mon, Wed, Fri/);
  a("#chores .task-title").click();
  assert.equal(a(".repeat-line select").value,"weekdays");
  a(".title-editor .member-choices button").click();
  assert.equal(a(".title-editor .member-choices button:last-child").dataset.turn,undefined);
  select(a,".repeat-line select","monthdays");
  [1,15,31].forEach(choose);
  a(".title-editor").requestSubmit();
  await until(()=>!a(".title-editor"));
  assert.deepEqual(item().scheduleDays,[1,15,31]);
  assert.equal(item().assignee,ids[1]);
  assert.equal(item().rotation,undefined);
  a("#chores .task-title").click();
  select(a,".repeat-line select","day");
  a(".interval input").value=3;
  a(".title-editor").requestSubmit();
  await until(()=>!a(".title-editor"));
  assert.equal(item().scheduleDays,undefined);
  assert.equal(item().every,3);
});

test("chore quick entry uses fixed weekdays and preserves manual choices while typing",async t=>{
  const server=shared(),a=await client(t,"a",server);
  a("#chores .category-icon").click();
  typeTitle(a,"Tidy every Monday");
  assert.equal(a(".repeat-line select").value,"weekdays");
  assert.equal(a('.schedule-days button[value="1"]').getAttribute("aria-pressed"),"true");
  a('.schedule-days button[value="5"]').click();
  typeTitle(a,"Tidy kitchen");
  a(".title-editor").requestSubmit();
  await until(()=>a("#chores .task-title"));
  assert.deepEqual(server.data.board.tasks[0].scheduleDays,[1,5]);
  a("#chores .category-icon").click();
  typeTitle(a,"Water every 3 days");
  a(".title-editor").requestSubmit();
  await until(()=>server.data.board.tasks.length===2);
  assert.equal(server.data.board.tasks[1].every,3);
  assert.equal(server.data.board.tasks[1].repeat,"day");
});
