// Run with Node and @electric-sql/pglite. All accounts are synthetic.
const {PGlite}=require("@electric-sql/pglite");
const {readFileSync,readdirSync}=require("node:fs");
const assert=require("node:assert/strict");
const {test}=require("node:test");
test("profiles grant no access, assignments stay in the family and removal repairs rotations",async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,is_anonymous boolean);
    create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub')::uuid$$;`);
  const root=__dirname+"/../supabase/migrations/";
  for (const file of readdirSync(root).filter(x=>/families|personal|icons|calendar_categories|family_people/.test(x)).sort())
    await db.exec(readFileSync(root+file,"utf8"));
  await db.exec(`insert into auth.users select ('00000000-0000-0000-0000-00000000000'||i)::uuid,i||'@example.invalid',now(),false from generate_series(1,3) i;
    insert into tree_do.families(id,owner_id,name)select id,id,'Shared' from auth.users where email like '1%';
    insert into tree_do.members select u.id,f.id from auth.users u cross join tree_do.families f where u.email not like '3%';
    set role authenticated;`);
  const id=i=>"00000000-0000-0000-0000-00000000000"+i;
  const actor=i=>db.exec("set request.jwt.claim.sub='"+id(i)+"'");
  const rpc=async(action="read",label=null,payload=null,target=id(1))=>(await db.query(
    "select public.tree_do_family($1,$2,$3,0,$4) as data",[action,target,label,payload&&JSON.stringify(payload)])).rows[0].data;
  await actor(1);
  const fields={name:"Alex",letter:"A",colour:"#33b679"};
  const result=await rpc("add_person",null,fields);
  const child=result.members.find(p=>p.profile);
  assert.equal(child.colorId,"2");
  assert.equal(result.people.length,1);
  await assert.rejects(rpc("icon",id(1),fields),{code:"PT422"});
  await db.query("select public.tree_do_calendar_categories($1)",[JSON.stringify([{name:"Private",keys:["9"]}])]);
  await actor(2);
  assert.equal((await db.query("select public.tree_do_calendar_categories() as prefs")).rows[0].prefs.personal,null);
  for(const action of ["add_person","edit_person","remove_person","icon"])
    await assert.rejects(rpc(action,action==="icon"?id(2):child.id,fields),{code:"42501"});
  const save=(assignee,rotation)=>rpc("save",null,{tasks:[{id:1,title:"Tidy",done:false,repeat:"week",assignee,rotation}],categories:[]});
  await assert.rejects(save(id(3)),/current family member/);
  await assert.rejects(save(child.id,[child.id,id(3)]),/Invalid rotation/);
  await save(child.id,[child.id,id(2)]);
  await actor(3);
  assert.equal((await rpc()).members,undefined);
  await assert.rejects(rpc("edit_person",child.id,fields),{code:"42501"});
  await actor(1);
  const cleaned=await rpc("remove_person",child.id);
  assert.equal(cleaned.board.tasks[0].assignee,id(2));
  assert.equal(cleaned.board.tasks[0].rotation,undefined);
  assert.equal(cleaned.members.length,2);
  await db.exec("set role anon");
  await assert.rejects(rpc(),{code:"42501"});
});

test("family holiday skips turns, preserves concurrent tasks and filters per-device push reminders",async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,is_anonymous boolean);
    create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub')::uuid$$;`);
  const root=__dirname+"/../supabase/migrations/";
  for (const file of readdirSync(root).sort()) {
    const sql=readFileSync(root+file,"utf8");
    if (/families|personal|icons|calendar_categories|family_people|calendar_alerts|family_holiday|chore_schedule/.test(file))
      await db.exec(sql);
    if (/tree_do_push/.test(file)) {
      // Only install the push tables. No scheduled jobs or external requests.
      await db.exec(sql.slice(sql.indexOf("create table tree_do.devices"),sql.indexOf("create index pending_alerts")));
      await db.exec("create table tree_do.push_config(keys jsonb,token text);create schema net;create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns int language sql as $$select 1$$;");
    }
  }
  const id=i=>"00000000-0000-0000-0000-00000000000"+i;
  await db.exec(`insert into auth.users select ('00000000-0000-0000-0000-00000000000'||i)::uuid,i||'@example.invalid',now(),false from generate_series(1,2) i;
    insert into tree_do.families(id,owner_id,name) values('${id(1)}','${id(1)}','Shared');
    insert into tree_do.members select u.id,f.id from auth.users u cross join tree_do.families f;
    set role authenticated;`);
  const actor=i=>db.exec("set request.jwt.claim.sub='"+id(i)+"'");
  const rpc=async(action,revision,payload)=>(await db.query(
    "select public.tree_do_family($1,$2,null,$3,$4) as data",[action,id(1),revision,JSON.stringify(payload)])).rows[0].data;
  await actor(1);
  const roster=(await db.query("select public.tree_do_family('add_person',$1,null,0,$2) as data",
    [id(1),JSON.stringify({name:"Kid",letter:"K"})])).rows[0].data;
  const kid=roster.members.find(m=>m.profile).id;
  const chore={id:1,title:"Dishes",categoryId:1,done:false,dueBy:"2096-01-31",repeat:"month",every:1,anchor:31,rotation:[kid,id(2)],assignee:kid};
  const holiday={start:"2096-01-31",end:"2096-02-29",people:[kid],chores:true,reminders:false,zone:"UTC"};
  const board={categories:[{name:"Chores",id:1}],tasks:[chore,{...chore,id:2,assignee:id(2)},
    {...chore,id:3,categoryId:undefined}],holiday};
  await actor(2);
  await assert.rejects(rpc("save",roster.revision,board),{code:"42501"});
  await actor(1);
  let result=await rpc("save",roster.revision,board);
  assert.deepEqual(result.board.tasks[0],{...chore,dueBy:"2096-03-31"});
  assert.equal(result.board.tasks[1].dueBy,chore.dueBy);
  assert.equal(result.board.tasks[2].dueBy,chore.dueBy);
  await actor(2);
  await assert.rejects(rpc("save",result.revision,{...result.board,holiday:null}),{code:"42501"});
  result=await rpc("save",result.revision,{tasks:[...result.board.tasks,{id:4,title:"Added",done:false}],categories:board.categories});
  assert.deepEqual(result.board.holiday,holiday);
  await actor(1);
  result=await rpc("save",result.revision,{...result.board,holiday:null});
  assert.deepEqual(result.board.tasks[0],chore);
  assert.equal(result.board.tasks[3].title,"Added");
  // A new task during a scheduled holiday also skips dates, and a manual
  // reschedule outside the period must survive cancellation.
  result=await rpc("save",result.revision,{...result.board,holiday:{...holiday,people:[]}});
  const weekly={...chore,id:5,dueBy:"2096-02-01",repeat:"week",every:2,anchor:1};
  result=await rpc("save",result.revision,{...result.board,tasks:[...result.board.tasks,weekly]});
  assert.equal(result.board.tasks[4].dueBy,"2096-03-14");
  assert.equal(result.board.tasks[1].dueBy,"2096-03-31");
  result.board.tasks[4].dueBy="2096-04-04";
  result=await rpc("save",result.revision,result.board);
  result=await rpc("save",result.revision,{...result.board,holiday:null});
  assert.equal(result.board.tasks[4].dueBy,"2096-04-04");
  await db.exec("reset role");
  const fixed=(await db.query(`select
    tree_do.after_holiday('{"repeat":"week","every":1,"scheduleDays":[1,3,5]}','2027-01-04','2027-01-07')::text as fri,
    tree_do.after_holiday('{"repeat":"month","every":1,"scheduleDays":[31]}','2028-01-31','2028-02-01')::text as march`)).rows[0];
  assert.deepEqual(fixed,{fri:"2027-01-08",march:"2028-03-31"});
  const {today,clock}=(await db.query("select (now() at time zone 'UTC')::date::text today,to_char(now() at time zone 'UTC','HH24:MI') clock")).rows[0];
  const tasks=[{id:5,title:"Shared",done:false,dueBy:today,remind:clock}];
  result=await rpc("save",result.revision,{...result.board,tasks,holiday:{...holiday,people:[id(1)],chores:false,reminders:true,start:today,end:today}});
  await db.exec(`insert into tree_do.devices(user_id,endpoint,keys,zone,prefs,enabled_at)
    select id,'https://example.invalid/'||id,'{}','UTC','{"reminders":true,"summary":"${clock}"}',now()-interval '1 hour' from auth.users;`);
  await db.query("insert into tree_do.personal(user_id,board) values($1,$2)",[id(1),JSON.stringify({tasks:[{...tasks[0],title:"Private"}],categories:[]})]);
  await db.exec("select tree_do.tick()");
  const alerts=(await db.query("select user_id,message from tree_do.alerts a join tree_do.devices d on d.id=a.device")).rows;
  assert.equal(alerts.length,4);
  assert.ok(alerts.some(a=>a.user_id===id(1)&&a.message.startsWith("Private")));
  assert.ok(!alerts.some(a=>a.user_id===id(1)&&a.message.startsWith("Shared")));
  assert.ok(alerts.some(a=>a.user_id===id(2)&&a.message.startsWith("Shared")));
});
