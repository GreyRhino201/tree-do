// Run with Node 24. No real credentials, calendars or external network.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const source = stripTypeScriptTypes(readFileSync(__dirname + "/../supabase/functions/google-calendar-callback/index.ts","utf8"));

function handler(mock) {
  let serve;
  const env = {
    GOOGLE_CLIENT_ID:"test.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET:"test-only-secret",
    SUPABASE_URL:"https://example.invalid", SUPABASE_SERVICE_ROLE_KEY:"test"
  };
  new Function("Deno","fetch",source)({
    env:{ get:key=>env[key] }, serve:fn=>{serve=fn;}
  },async (url,options)=>{
    if (url.endsWith("/auth/v1/user")) return Response.json({id:"verified",email_confirmed_at:"2026-01-01"});
    if (url.endsWith("/token")) return Response.json({access_token:"test-access"});
    const result = await mock(url,options);
    return result instanceof Response ? result : Response.json(result);
  });
  return async (body, signedIn=true) => serve(new Request("https://example.invalid",{
    method:"POST",headers:signedIn?{Authorization:"Bearer test"}:{},body:JSON.stringify(body)
  }));
}

test("Calendar authorization requests calendar list and event access and refuses missing or expired state",async()=>{
  const send = handler((url,options)=>{
    const {actor,operation}=JSON.parse(options.body);
    assert.equal(actor,"verified");
    if (operation==="begin") return true;
    assert.equal(operation,"consume");
    return null;
  });
  assert.equal((await send({action:"start"},false)).status,401);
  const {url,state}=await (await send({action:"start",actor:"another"})).json();
  const params=new URL(url).searchParams;
  assert.equal(params.get("state"),state);
  assert.equal(params.get("code_challenge_method"),"S256");
  assert.deepEqual(params.get("scope").split(" ").map(s=>s.split("/").pop()),["calendar.calendarlist.readonly","calendar.events"]);
  const stale=await send({action:"finish",state,code:"invalid"});
  assert.equal(stale.status,400);
  assert.match((await stale.json()).error,/expired/);
});

test("Only the owner can choose the family destination",async()=>{
  const send=handler(()=>({owner:false,link:"my-link"}));
  assert.equal((await send({action:"save",link:"my-link",shared:"rogue",owner:true})).status,403);
});

test("Family reads only its selected calendar and keeps private titles hidden",async()=>{
  const send=handler((url,options)=>{
    if (url.endsWith("/tree_do_google")) {
      if (JSON.parse(options.body).operation==="own") return null;
      assert.equal(JSON.parse(options.body).operation,"family");
      return {token:"secret",shared:{id:"home",name:"Shared",key:"dest"}};
    }
    const event={start:{date:"2026-03-28"},end:{date:"2026-03-29"},summary:"Sensitive",colorId:"11"};
    assert(url.includes("/home/"));
    return {items:[{...event,visibility:"private"},{...event,summary:"Shopping"}]};
  });
  const reply=await send({action:"events",family:"test",start:"2026-03-01",end:"2026-04-01"});
  const data=await reply.json();
  assert.deepEqual(data.destination,{name:"Shared",key:"dest"});
  assert.deepEqual(data.events.map(e=>e.title),["Busy","Shopping"]);
  assert.equal(data.events[0].colorId,undefined);
  assert.equal(data.events[1].colorId,"11");
  assert.doesNotMatch(JSON.stringify(data),/Sensitive|secret|test-access/);
});

test("Google inserts use only server-selected calendars, handle midnight and retry without a new ID",async()=>{
  const writes=[];
  const send=handler((url,options)=>{
    if(url.endsWith("/tree_do_google")) {
      const shared=JSON.parse(options.body).operation==="family";
      return shared ? {shared:{id:"home@example.com",key:"family-key"},token:"secret"} :
        {personal:{id:"private",key:"personal-key"},token:"mine"};
    }
    writes.push({url,body:JSON.parse(options.body)});
    return {id:"ok"};
  });
  const event={date:"2026-03-23",title:"Swimming",colorId:"7",from:1435,to:1440,timeZone:"Europe/Amsterdam",
    repeat:"week",every:2,weekdays:[0,2],until:"2026-04-08T21:59:59Z",requestId:crypto.randomUUID(),
    attendees:[{email:"other@example.invalid"}]};
  const body={action:"create",key:"family-key",family:"family",id:"rogue",event};
  assert.equal((await send({...body,key:"stale"})).status,400);
  assert.equal((await send({...body,event:{...event,from:1436}})).status,400);
  assert.equal(writes.length,0);
  assert.equal((await send(body)).status,200);
  assert.equal((await send(body)).status,200);
  assert.equal((await send({...body,key:"personal-key",family:null})).status,200);
  assert.match(writes[0].url,/home%40example.com\/events/);
  assert.match(writes[2].url,/private\/events/);
  assert.equal(writes[0].body.id,writes[1].body.id);
  assert.equal(writes[0].body.colorId,"7");
  assert.equal(writes[0].body.attendees,undefined);
  assert.equal(writes[0].body.end.dateTime,"2026-03-24T00:00:00");
  assert.deepEqual(writes[0].body.recurrence,["RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=MO,WE;UNTIL=20260408T215959Z"]);
});

test("Only the chosen Google event is patched, with a matching version and allowed fields",async()=>{
  const writes=[];
  const send=handler((url,options)=>{
    if (url.endsWith("/tree_do_google")) return {personal:{key:"mine",id:"a@example.com"},token:"secret"};
    assert.match(url,/a%40example.com\/events\/evt_20260601T100000Z/);
    if (!options.method) return {id:"evt_20260601T100000Z",etag:'"1"',recurringEventId:"evt",
      start:{dateTime:"2026-06-01T10:00:00Z"},end:{dateTime:"2026-06-01T11:00:00Z"}};
    writes.push(options);
    return new Response(null,{status:options.method==="DELETE"?204:200});
  });
  const event={id:"evt_20260601T100000Z",etag:'"1"',title:"Lunch",attendees:["ignore"],recurrence:["ignore"]};
  const body={action:"update",key:"mine",event};
  assert.equal((await send({...body,key:"changed"})).status,400);
  assert.equal((await send({...body,event:{...event,etag:'"0"'}})).status,400);
  assert.equal(writes.length,0);
  assert.equal((await send(body)).status,200);
  assert.equal(writes[0].method,"PATCH");
  assert.deepEqual(JSON.parse(writes[0].body),{summary:"Lunch"});
  assert.equal(writes[0].headers["If-Match"],'"1"');
  assert.equal((await send({...body,action:"delete"})).status,200);
  assert.equal(writes[1].method,"DELETE");
  assert.equal(writes[1].body,undefined);
});

test("Family changes enforce ownership and reject private events, series masters and concurrent writes",async()=>{
  let event={id:"evt",etag:"version",start:{date:"2026-05-01"},end:{date:"2026-05-02"}};
  let owner=false,writes=0;
  const send=handler((url,options)=>{
    if (url.endsWith("/tree_do_google")) {
      const shared={key:"shared",id:"calendar"};
      return JSON.parse(options.body).operation==="own" ? {owner,shared} : {token:"secret",shared};
    }
    if (!options.method) return event;
    writes++;
    return new Response(null,{status:412});
  });
  const body={action:"delete",family:"home",key:"shared",owner:true,event:{id:"evt",etag:"version"}};
  assert.equal((await send(body)).status,400);
  event.extendedProperties={private:{treeDoCreator:"verified"}};
  assert.match((await (await send(body)).json()).error,/changed/);
  assert.equal(writes,1);
  owner=true;
  event.visibility="private";
  assert.equal((await send(body)).status,400);
  event.visibility="default";
  event.recurrence=["RRULE:FREQ=DAILY"];
  assert.equal((await send(body)).status,400);
  assert.equal(writes,1);
  delete event.recurrence;
  delete event.extendedProperties;
  assert.match((await (await send(body)).json()).error,/changed/);
  assert.equal(writes,2);
});

test("Google colour patches preserve other fields, support reset and reject unknown IDs",async()=>{
  const writes=[];
  const send=handler((url,options)=>{
    if (url.endsWith("/tree_do_google")) return {personal:{key:"mine",id:"a"},token:"secret"};
    if (!options.method) return {id:"evt",etag:"v1",colorId:"1"};
    writes.push(JSON.parse(options.body));
    return {id:"evt"};
  });
  const patch=colorId=>send({action:"update",key:"mine",event:{id:"evt",etag:"v1",colorId}});
  assert.equal((await patch("6")).status,200);
  assert.equal((await patch(null)).status,200);
  assert.equal((await patch("12")).status,400);
  assert.deepEqual(writes,[{colorId:"6"},{colorId:null}]);
});
