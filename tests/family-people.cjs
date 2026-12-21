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
