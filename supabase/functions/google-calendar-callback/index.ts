// The OAuth redirect has no Supabase JWT. GET only forwards the one-use
// authorization code. Every data operation requires an authenticated POST.
const env = (key: string) => Deno.env.get(key) || "";
const base = env("SUPABASE_URL");
const service = env("SUPABASE_SERVICE_ROLE_KEY");
const client_id = env("GOOGLE_CLIENT_ID").trim();
const client_secret = env("GOOGLE_CLIENT_SECRET").trim();
const redirect_uri = base + "/functions/v1/google-calendar-callback";
const app = "https://greyrhino201.github.io/tree-do/";
const cors = {
  "Access-Control-Allow-Origin": new URL(app).origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer"
};
const scopes = ["calendar.calendarlist.readonly","calendar.events"].map(s => "https://www.googleapis.com/auth/" + s);
const ready = client_id.endsWith(".apps.googleusercontent.com") && client_secret.length > 10;
const json = (data: unknown, status = 200) => Response.json(data, { headers: cors, status });
type Source = { token:string };
type Calendar = { id: string; summary: string; summaryOverride?: string; backgroundColor?: string; primary?: boolean };
type Stamp = { dateTime?: string; date?: string };
type EventItem = { start: Stamp; end: Stamp; summary?: string; visibility?: string; transparency?: string; status: string };
class PublicError extends Error {}

async function api(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error("Service unavailable");
  return response.json();
}
async function rpc(actor: string, operation: string, args = {}) {
  return api(base + "/rest/v1/rpc/tree_do_google", {
    method: "POST", headers: { apikey: service, Authorization: "Bearer " + service, "Content-Type":"application/json" },
    body: JSON.stringify({ actor, operation, args })
  });
}
async function token(params: Record<string,string>) {
  const data = await api("https://oauth2.googleapis.com/token", {
    method:"POST", body: new URLSearchParams({ client_id, client_secret, ...params })
  });
  if (!data.access_token) throw Error("No token");
  return data;
}
async function access(source: Source) {
  return (await token({ grant_type:"refresh_token", refresh_token:source.token })).access_token;
}
async function pages<T>(bearer: string, path: string, options: Record<string,string>) {
  const items: T[] = [];
  const query = new URLSearchParams(options);
  for (let i=0; i<10; i++) {
    const data = await api("https://www.googleapis.com/calendar/v3/" + path + "?" + query,
      { headers:{ Authorization:"Bearer " + bearer } });
    items.push(...(data.items || []));
    if (!data.nextPageToken) return items;
    query.set("pageToken",data.nextPageToken);
  }
  throw Error("Too many results");
}
async function calendars(bearer: string) {
  return pages<Calendar>(bearer,"users/me/calendarList", {
    minAccessRole:"writer", maxResults:"250",
    fields:"nextPageToken,items(id,summary,summaryOverride,backgroundColor,primary)"
  });
}
type Target = { id:string; name:string; key:string; colour?:string };
function eventURL(target:Target) {
  return "calendars/" + encodeURIComponent(target.id) + "/events";
}
async function sourceEvents(bearer:string, target:Target, timeMin:string, timeMax:string, family:boolean) {
  const events = await pages<EventItem>(bearer,eventURL(target),{
    timeMin,timeMax,singleEvents:"true",maxResults:"1000",
    fields:"nextPageToken,items(start,end,status,visibility,summary)"
  });
  return events.flatMap(event => {
    if (event.status === "cancelled") return [];
    const hide = family && ["private","confidential"].includes(event.visibility || "");
    return [{
      title:hide ? "Busy" : (event.summary || "Untitled event").slice(0,200),
      start:event.start.date || event.start.dateTime, end:event.end.date || event.end.dateTime,
      colour:target.colour
    }];
  });
}

type Draft = {
  title:string; date:string; from:number; to:number; repeat:string; every:number;
  weekdays:number[]; until:string; timeZone:string; requestId:string;
};
async function insertEvent(bearer:string, target:Target, actor:string, draft:Draft) {
  // Construct a strict subset of the Google payload. A member cannot supply
  // attendees, a different calendar, conference links or arbitrary API options.
  const { title,date,from,to,repeat,every,weekdays,until,timeZone,requestId } = draft;
  const frequencies = new Map([["day","DAILY"],["week","WEEKLY"],["month","MONTHLY"],["year","YEARLY"]]);
  if (typeof title!=="string" || !title.trim() || title.length>200 ||
    !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isInteger(from) || !Number.isInteger(to) ||
    from<0 || to>1440 || from>=to || from%5 || to%5 || typeof timeZone!=="string" ||
    !/^[a-f0-9-]{36}$/.test(requestId)) throw new PublicError("Check your event title and time.");
  const day = new Date(date+"T00:00:00Z");
  if (day.toISOString().slice(0,10)!==date) throw new PublicError("Invalid date.");
  new Intl.DateTimeFormat("en",{timeZone});
  const stamp = (minutes:number) => ({
    dateTime:new Date(+day + minutes*60000).toISOString().slice(0,19), timeZone
  });
  const recurrence:string[] = [];
  if (repeat) {
    const end = new Date(until);
    if (!frequencies.has(repeat) || !Number.isInteger(every) || every<1 || every>365 ||
        !(+end > +day)) throw new PublicError("Check the repeat interval and end date.");
    let rule = "RRULE:FREQ="+frequencies.get(repeat)+";INTERVAL="+every;
    if (repeat==="week") {
      const labels = ["MO","TU","WE","TH","FR","SA","SU"];
      if (!Array.isArray(weekdays) || weekdays.length>7 || !weekdays.includes((day.getUTCDay()+6)%7) ||
        weekdays.some(n=>!Number.isInteger(n) || !labels[n])) throw new PublicError("Choose valid weekdays.");
      rule+=";WKST=MO;BYDAY="+weekdays.map(n=>labels[n]).join(",");
    }
    recurrence.push(rule+";UNTIL="+end.toISOString().replaceAll("-","").replaceAll(":","").replace(".000",""));
  }
  // An ambiguous network failure can be retried without inserting a duplicate.
  const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(actor+target.key+requestId));
  const id = Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
  const endpoint = "https://www.googleapis.com/calendar/v3/"+eventURL(target);
  const headers = {Authorization:"Bearer "+bearer,"Content-Type":"application/json"};
  const response = await fetch(endpoint+"?fields=id", {
    method:"POST", headers, redirect:"error", signal:AbortSignal.timeout(12000),
    body:JSON.stringify({id,summary:title.trim(),start:stamp(from),end:stamp(to),
      recurrence:recurrence.length ? recurrence : undefined})
  });
  await response.body?.cancel();
  if (response.status===409) {
    const existing = await api(endpoint+"/"+id+"?fields=id,status",{headers});
    if (existing.id===id && existing.status!=="cancelled") return;
  }
  if (!response.ok) throw new PublicError("Google couldn’t save this event. Check calendar access and try again.");
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null,{headers:cors});
  if (req.method === "GET") {
    const p = new URL(req.url).searchParams;
    if (!p.has("state")) return json({ configured:ready });
    const fragment = new URLSearchParams({ google_state:p.get("state")!, google_code:p.get("code") || "" });
    return new Response(null,{ status:303,headers:{ ...cors, Location:app + "#" + fragment } });
  }
  if (req.method !== "POST") return json({},405);
  const authorization = req.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return json({},401);
  const user = await api(base + "/auth/v1/user", { headers:{apikey:service, Authorization:authorization} }).catch(()=>null);
  if (!user?.id || !user.email_confirmed_at || user.is_anonymous) return json({},401);
  const actor = user.id;
  try {
    const body = await req.json();
    if (!ready && body.action !== "disconnect") return json({error:"Calendar setup is incomplete."},503);
    if (body.action === "start") {
      const state = crypto.randomUUID();
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const hash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
      const code_challenge = btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
      await rpc(actor,"begin",{ state, verifier });
      const params = new URLSearchParams({ client_id, redirect_uri, response_type:"code", state,
        scope:scopes.join(" "), access_type:"offline", prompt:"select_account consent",
        code_challenge, code_challenge_method:"S256" });
      return json({ state, url:"https://accounts.google.com/o/oauth2/v2/auth?" + params });
    }
    if (body.action === "finish") {
      const code_verifier = await rpc(actor,"consume",{state:body.state});
      if (!code_verifier || !body.code) throw new PublicError("Connection expired. Try connecting again.");
      const result = await token({grant_type:"authorization_code",code:body.code,redirect_uri,code_verifier});
      if (!result.refresh_token || !scopes.every(scope => result.scope?.split(" ").includes(scope)))
        throw new PublicError("Please allow both Calendar permissions when connecting.");
      await rpc(actor,"link",{token:result.refresh_token});
      return json({connected:true});
    }
    if (["events","target","create"].includes(body.action)) {
      const family = Boolean(body.family);
      const source = family ? await rpc(actor,"family",{family:body.family}) : await rpc(actor,"own");
      const target: Target = family ? source?.shared : source?.personal;
      if (body.action === "create") {
        if (!target || target.key !== body.key) throw new PublicError("Calendar changed. Reopen this event before saving.");
        const bearer = await access(source);
        await insertEvent(bearer,target,actor,body.event);
        return json({created:true});
      }
      const destination = target ? {name:target.name,key:target.key} : null;
      if (!target || body.action === "target") return json({events:[],destination});
      const first = new Date(body.start), last = new Date(body.end);
      if (!(last > first && +last - +first <= 40 * 86400000)) return json({},400);
      try {
        const events = await sourceEvents(await access(source),target,first.toISOString(),last.toISOString(),family);
        return json({events,destination});
      } catch {
        return json({events:[],destination,partial:true});
      }
    }
    const own = await rpc(actor,"own");
    if (body.action === "settings") {
      if (!own) return json({connected:false});
      try {
        const list = await calendars(await access(own));
        return json({connected:true,link:own.link,family:own.family,owner:own.owner,
          personal:own.personal?.id, shared:own.shared?.id,calendars:list.map(c=>({
            id:c.id,name:c.summaryOverride || c.summary,colour:c.backgroundColor
          }))});
      } catch {
        return json({connected:true,link:own.link,expired:true});
      }
    }
    if (!own || body.link !== own.link) throw new PublicError("Connection changed. Reopen settings.");
    if (body.action === "disconnect") {
      await rpc(actor,"unlink",{link:own.link});
      const revoked = await fetch("https://oauth2.googleapis.com/revoke",{
        method:"POST",body:new URLSearchParams({ token:own.token }), signal:AbortSignal.timeout(5000)
      }).then(r=>r.ok).catch(()=>false);
      return json({revoked});
    }
    if (body.action === "save") {
      if (!own.owner && "shared" in body) return json({error:"Only the family owner can select a family calendar."},403);
      const list = await calendars(await access(own));
      function selected(id:string) {
        if (id==="") return null;
        const c = list.find(c=>c.id===id);
        if (!c) throw new PublicError("Choose a calendar you can edit.");
        return {id:c.id,name:c.summaryOverride || c.summary,colour:c.backgroundColor,key:crypto.randomUUID()};
      }
      const link = await rpc(actor,"choose",{link:own.link,personal:selected(body.personal),
        ...(own.owner ? {family:body.family,shared:selected(body.shared)} : {})});
      return json({saved:true,link});
    }
    return json({},400);
  } catch (e) {
    return json({error:e instanceof PublicError ? e.message : "Could not reach Google Calendar. Try again."},400);
  }
});
