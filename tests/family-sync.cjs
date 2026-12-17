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
  window.TreeAuth = { AuthClient: class {
    getSession() { return { data: { session } }; }
    onAuthStateChange(callback) { callback("INITIAL_SESSION", session); }
  }};
  Object.assign(window, {
    structuredClone, AbortSignal, confirm: () => true, matchMedia: () => ({ matches: true }),
    fetch: async (url, options) => {
      if (url.endsWith("_personal")) return Response.json({ revision: 0, board: { tasks: [], categories: [] } });
      const args = JSON.parse(options.body);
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
  window.eval(read("app.js") + "\n" + read("family.js"));
  const find = selector => window.document.querySelector(selector);
  await until(() => !find("#workspace").hidden);
  find("#family-list").click();
  await until(() => find("#list-title").textContent === "Shared");
  return find;
}

function shared() {
  return { data: { id: "shared", name: "Shared", revision: 0, board: { tasks: [], categories: [] } },
    conflicts: 0, writes: 0 };
}

function add(find, title) {
  find("#task").value = title;
  find("#quick-add").requestSubmit();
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
  await until(() => !a("#task").value && !b("#task").value);
  assert.equal(server.conflicts, 1);
  assert.deepEqual(server.data.board.tasks.map(item => item.title).sort(), ["Bread", "Milk"]);
  assert.equal(new Set(server.data.board.tasks.map(item => item.id)).size, 2);
  a(".task-check").click();
  await until(() => !a("#undo-bar").hidden);
  add(b, "Tea");
  await until(() => !b("#task").value);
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
  assert.equal(b(".title-editor input").value, "Second");
  assert.equal(server.data.board.tasks[0].title, "First");
});

test("stale deletion and backup restore cannot remove a new subtask", async t => {
  const server = shared();
  server.data.board.tasks.push({ id: 1, title: "Dinner", done: false });
  const a = await client(t, "a", server);
  const b = await client(t, "b", server);
  a(".task-fold").click();
  a(".subtask-form input").value = "Get pasta";
  a(".subtask-form").requestSubmit();
  await until(() => a("li li"));
  b(".task-options").click();
  b(".task-delete").click();
  await until(() => !b("#retry").hidden);
  assert.equal(server.data.board.tasks.length, 2);
  const file = b("#backup-file");
  Object.defineProperty(file, "files", { value: [{ text: async () => '{"version":2,"tasks":[],"categories":[]}' }] });
  await file.onchange();
  assert.equal(server.writes, 1);
  assert.equal(server.data.board.tasks[1].title, "Get pasta");
});

test("repeat advances through leap day, retains member and reminder and can be undone", async t => {
  const server = shared();
  const id = "aaaaaaaa-1111-4111-8111-111111111111";
  server.data.members = [{ id, letter: "A", colour: "#126548" }];
  const a = await client(t, "a", server);
  a("#quick-add .quiet-button").click();
  a("#quick-add input[type=date]").value = "2096-01-31";
  a("#quick-add select[aria-label=Repeat]").value = "month";
  a("#quick-add input[type=time]").value = "07:45";
  a("#quick-add .member-choices button").click();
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
  a("#settings-back").click();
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
  a("#day-add .quiet-button").click();
  a("#day-add input[type=text]").value = "Bins";
  a("#day-add select[aria-label=Repeat]").value = "week";
  a("#day-add input[type=number]").value = "2";
  a("#day-add input[type=time]").value = "19:00";
  a("#day-add select[aria-label='Reminder day']").selectedIndex = 1;
  a("#day-add .member-choices button").click();
  a("#day-add").requestSubmit();
  await until(() => a("#agenda .member-icon"));
  const task = server.data.board.tasks[0];
  assert.ok(task.dueBy.endsWith("-01"));
  assert.equal(task.assignee, id);
  assert.equal(task.repeat, "week");
  assert.equal(task.every, 2);
  assert.equal(task.early, true);
  assert.equal(task.remind, "19:00");
});
