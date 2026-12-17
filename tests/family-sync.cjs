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
  const session = { user: { id }, access_token: id };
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
