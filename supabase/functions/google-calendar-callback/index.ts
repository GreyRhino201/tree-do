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
type Stamp = { dateTime?: string; date?: string; timeZone?:string };
type Extras = {location?:string; reminders?:{useDefault:boolean;overrides?:{method:string;minutes:number}[]}};
type EventItem = Extras & {
  originalStartTime?:Stamp; description?:string; transparency?:string; attendees?:unknown[];
  conferenceData?:unknown; attachments?:unknown[]; organizer?:{self?:boolean};
  id:string; etag:string; colorId?:string; start:Stamp; end:Stamp; summary?:string; visibility?:string;
  status:string; eventType?:string; locked?:boolean; recurringEventId?:string;
  recurrence?:string[]; extendedProperties?:{ private?:{ treeDoCreator?:string } };
};
type Rights = { family:boolean; owner:boolean; actor:string };
const eventFields = "id,etag,colorId,start,end,status,visibility,summary,eventType,locked,recurringEventId,recurrence,extendedProperties,location,reminders,originalStartTime";
function hiddenEvent(event:EventItem, rights:Rights) {
  return rights.family && ["private","confidential"].includes(event.visibility || "");
}
function editable(event:EventItem, rights:Rights) {
  // Never accept a recurrence master ID, even from a hand-crafted request.
  return Boolean(event.id && event.etag && !event.locked && !event.recurrence?.length &&
    (!event.eventType || event.eventType==="default") && event.status!=="cancelled" &&
    !hiddenEvent(event,rights) && (!rights.family || rights.owner ||
      event.extendedProperties?.private?.treeDoCreator===rights.actor));
}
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
async function sourceEvents(bearer:string, target:Target, timeMin:string, timeMax:string, rights:Rights) {
  const events = await pages<EventItem>(bearer,eventURL(target),{
    timeMin,timeMax,singleEvents:"true",maxResults:"1000",
    fields:"nextPageToken,items("+eventFields+")"
  });
  return events.flatMap(event => {
    if (event.status === "cancelled") return [];
    const hide = hiddenEvent(event,rights);
    return [{
      title:hide ? "Busy" : (event.summary || "Untitled event").slice(0,200),
      start:event.start.date || event.start.dateTime, end:event.end.date || event.end.dateTime,
      edit:editable(event,rights) ? {id:event.id,etag:event.etag,key:target.key,recurring:Boolean(event.recurringEventId)} : undefined,
      location:hide ? undefined : event.location,
      reminders:hide || !editable(event,rights) ? undefined : event.reminders,
      colorId:hide ? undefined : event.colorId, colour:target.colour
    }];
  });
}

function eventColor(value:unknown) {
  if (typeof value !== "string" || !/^(?:[1-9]|10|11)$/.test(value))
    throw new PublicError("Choose a valid event colour.");
  return value;
}

function extras(input:Extras) {
  const clean:Extras = {};
  if (input.location !== undefined) {
    if (typeof input.location !== "string" || input.location.length > 1024) throw new PublicError("Check the location.");
    clean.location = input.location.trim();
  }
  if (input.reminders !== undefined) {
    const {useDefault,overrides=[]} = input.reminders;
    if (typeof useDefault !== "boolean" || !Array.isArray(overrides) || overrides.length>5 ||
        overrides.some(r=>!["email","popup"].includes(r.method) || !Number.isInteger(r.minutes) || r.minutes<0 || r.minutes>40320))
      throw new PublicError("Choose up to five alerts within four weeks.");
    clean.reminders = useDefault ? {useDefault:true} : {useDefault:false,overrides:overrides.map(({method,minutes})=>({method,minutes}))};
  }
  return clean;
}

type Draft = Extras & {
  colorId?:string;
  title:string; date:string; lastDate?:string; allDay?:boolean; from:number; to:number; repeat:string; every:number;
  weekdays:number[]; until:string; timeZone:string; requestId:string;
};
async function insertEvent(bearer:string, target:Target, actor:string, draft:Draft, family:boolean) {
  // Construct a strict subset of the Google payload. A member cannot supply
  // attendees, a different calendar, conference links or arbitrary API options.
  const { title,date,lastDate=date,allDay=false,from,to,repeat,every,weekdays,until,timeZone,requestId } = draft;
  const frequencies = new Map([["day","DAILY"],["week","WEEKLY"],["month","MONTHLY"],["year","YEARLY"]]);
  if (typeof title!=="string" || !title.trim() || title.length>200 ||
    !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isInteger(from) || !Number.isInteger(to) ||
    typeof allDay!=="boolean" || typeof lastDate!=="string" || !/^\d{4}-\d\d-\d\d$/.test(lastDate) || lastDate<date ||
    from<0 || from>=1440 || to<0 || to>1440 || (lastDate===date && from>=to) || from%5 || to%5 || typeof timeZone!=="string" ||
    !/^[a-f0-9-]{36}$/.test(requestId)) throw new PublicError("Check your event title and time.");
  const day = new Date(date+"T00:00:00Z");
  const last = new Date(lastDate+"T00:00:00Z");
  if (day.toISOString().slice(0,10)!==date || last.toISOString().slice(0,10)!==lastDate)
    throw new PublicError("Invalid date.");
  new Intl.DateTimeFormat("en",{timeZone});
  const stamp = (base:Date,minutes:number) => ({
    dateTime:new Date(+base + minutes*60000).toISOString().slice(0,19), timeZone
  });
  const recurrence:string[] = [];
  if (repeat) {
    const end = new Date(until);
    if (!frequencies.has(repeat) || !Number.isInteger(every) || every<1 || every>365 ||
        (allDay ? !(+end>=+day && end.toISOString().slice(0,10)===until) : !(+end > +day)))
      throw new PublicError("Check the repeat interval and end date.");
    let rule = "RRULE:FREQ="+frequencies.get(repeat)+";INTERVAL="+every;
    if (repeat==="week") {
      const labels = ["MO","TU","WE","TH","FR","SA","SU"];
      if (!Array.isArray(weekdays) || weekdays.length>7 || !weekdays.includes((day.getUTCDay()+6)%7) ||
        weekdays.some(n=>!Number.isInteger(n) || !labels[n])) throw new PublicError("Choose valid weekdays.");
      rule+=";WKST=MO;BYDAY="+weekdays.map(n=>labels[n]).join(",");
    }
    recurrence.push(rule+";UNTIL="+(allDay ? until.replaceAll("-","") :
      end.toISOString().replaceAll("-","").replaceAll(":","").replace(".000","")));
  }
  // An ambiguous network failure can be retried without inserting a duplicate.
  const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(actor+target.key+requestId));
  const id = Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
  const endpoint = "https://www.googleapis.com/calendar/v3/"+eventURL(target);
  const headers = {Authorization:"Bearer "+bearer,"Content-Type":"application/json"};
  const response = await fetch(endpoint+"?fields=id", {
    method:"POST", headers, redirect:"error", signal:AbortSignal.timeout(12000),
    body:JSON.stringify({id,...extras(draft),summary:title.trim(),
      start:allDay ? {date} : stamp(day,from),
      end:allDay ? {date:new Date(+last+86400000).toISOString().slice(0,10)} : stamp(last,to),
      colorId:draft.colorId === undefined ? undefined : eventColor(draft.colorId),
      extendedProperties:family ? {private:{treeDoCreator:actor}} : undefined,
      recurrence:recurrence.length ? recurrence : undefined})
  });
  await response.body?.cancel();
  if (response.status===409) {
    const existing = await api(endpoint+"/"+id+"?fields=id,status",{headers});
    if (existing.id===id && existing.status!=="cancelled") return;
  }
  if (!response.ok) throw new PublicError("Google couldn’t save this event. Check calendar access and try again.");
}

type Change = Extras & { allDay?:boolean; zone?:string; scope?:"one"|"future"|"all"; seriesTag?:string; rule?:string|null; colorId?:string|null; id:string; etag:string; title?:string; start?:string; end?:string };
function eventPatch(event:EventItem, change:Change) {
  const patch:Extras & {summary?:string;start?:Stamp;end?:Stamp;colorId?:string|null;recurrence?:string[]} = extras(change);
  const wasAllDay = Boolean(event.start?.date);
  const allDay = change.allDay ?? wasAllDay;
  if (typeof allDay!=="boolean" || (allDay!==wasAllDay && (!change.start || !change.end)))
    throw new PublicError("Set the start and end for this event.");
  if (change.rule !== undefined) {
    if (change.rule === null) patch.recurrence = [];
    else {
      const match = /^RRULE:FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY);INTERVAL=([1-9]\d{0,2})(?:;BYDAY=(?:MO|TU|WE|TH|FR|SA|SU)(?:,(?:MO|TU|WE|TH|FR|SA|SU)){0,6})?(?:;UNTIL=(\d{8}(?:T\d{6}Z)?))?$/.exec(change.rule);
      if (!match || Number(match[2])>365 || (match[3] && allDay!==(match[3].length===8)))
        throw new PublicError("Check the repeat pattern and end date.");
      patch.recurrence = [change.rule];
    }
  }
  // Omit unchanged colours. Explicit null restores the calendar default.
  if (change.colorId !== undefined) patch.colorId = change.colorId === null ? null : eventColor(change.colorId);
  if (change.title !== undefined) {
    if (typeof change.title!=="string" || !change.title.trim() || change.title.length>200)
      throw new PublicError("Enter a title of up to 200 characters.");
    patch.summary = change.title.trim();
  }
  if (change.start !== undefined || change.end !== undefined) {
    const {start,end} = change;
    const valid = (value:string) => {
      if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false;
      const iso = new Date(value).toISOString();
      return value === (allDay ? iso.slice(0,10) : iso);
    };
    if (!start || !end || !valid(start) || !valid(end) || start>=end)
      throw new PublicError("Check the event dates and times.");
    patch.start = allDay ? {date:start} : {dateTime:start,timeZone:event.start.timeZone};
    patch.end = allDay ? {date:end} : {dateTime:end,timeZone:event.end.timeZone};
  }
  if (!allDay && (change.rule || wasAllDay) && !event.start.timeZone) {
    if (!change.zone) throw new PublicError("Recurring events need a calendar time zone.");
    new Intl.DateTimeFormat("en",{timeZone:change.zone});
    patch.start={...(patch.start || event.start),timeZone:change.zone};
    patch.end={...(patch.end || event.end),timeZone:change.zone};
  }
  if (!Object.keys(patch).length) throw new PublicError("No changes to save.");
  return patch;
}

async function changeEvent(bearer:string,target:Target,rights:Rights,change:Change,remove:boolean,inspect=false) {
  if (typeof change.id!=="string" || !/^[a-zA-Z0-9_-]{1,1100}$/.test(change.id))
    throw new PublicError("Invalid event.");
  const url = "https://www.googleapis.com/calendar/v3/"+eventURL(target)+"/"+change.id;
  const headers = {Authorization:"Bearer "+bearer};
  const stale = "This event changed or was removed. Close it and reopen the latest version.";
  const current = await fetch(url+"?fields="+eventFields,{headers,redirect:"error",signal:AbortSignal.timeout(8000)});
  if (!current.ok) throw new PublicError(stale);
  const event:EventItem = await current.json();
  if (event.id!==change.id || !editable(event,rights)) throw new PublicError("This event is read-only.");
  if (event.etag!==change.etag) throw new PublicError(stale);
  if (inspect || change.scope==="all" || change.scope==="future") {
    const parent = event.recurringEventId;
    if (!parent || !/^[a-zA-Z0-9_-]+$/.test(parent)) throw new PublicError("Series unavailable.");
    const root = "https://www.googleapis.com/calendar/v3/"+eventURL(target);
    const masterURL = root+"/"+parent;
    const response = await fetch(masterURL+"?fields="+eventFields+",description,transparency,organizer,attendees,conferenceData,attachments",
      {headers,redirect:"error",signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new PublicError(stale);
    const master:EventItem = await response.json();
    if (master.id!==parent || !master.recurrence?.length || master.recurringEventId ||
        !editable({...master,recurrence:undefined},rights)) throw new PublicError("This series is read-only.");
    if (inspect) return {etag:master.etag,recurrence:master.recurrence,start:master.start,end:master.end};
    if (change.seriesTag!==master.etag) throw new PublicError(stale);
    const stamp = (s:Stamp) => s.date || s.dateTime!;
    const pivot = event.originalStartTime || event.start;
    const first = Date.parse(stamp(pivot))===Date.parse(stamp(master.start));
    const whole = change.scope==="all" || first;
    if (!whole && change.start && Date.parse(change.start)<Date.parse(stamp(master.start)))
      throw new PublicError("Choose a start within the series.");
    let created:string|undefined;
    let createdTag:string|undefined;
    let patch;
    if (whole) {
      if (!remove) patch = eventPatch(master,change);
    } else {
      const rule = master.recurrence[0];
      if (master.recurrence.length!==1 || !rule.startsWith("RRULE:"))
        throw new PublicError("Split multi-rule series in Google Calendar.");
      let remainingRule = rule;
      if (!remove && change.rule===undefined && /;COUNT=/.test(rule)) {
        const occurrences = await pages<{originalStartTime:Stamp}>(bearer,eventURL(target)+"/"+parent+"/instances",{
          fields:"nextPageToken,items(originalStartTime)",maxResults:"2500",showDeleted:"true"
        });
        const remaining = occurrences.filter(item=>item.originalStartTime &&
          Date.parse(stamp(item.originalStartTime))>=Date.parse(stamp(pivot))).length;
        if (!remaining) throw new PublicError(stale);
        remainingRule = rule.replace(/;COUNT=\d+/,";COUNT="+remaining);
      }
      const until = new Date(Date.parse(stamp(pivot))-(pivot.date ? 86400000 : 1000)).toISOString()
        .replace(/[-:]/g,"").replace(".000","").slice(0,pivot.date ? 8 : 16);
      patch = {recurrence:[rule.replace(/;(?:UNTIL|COUNT)=[^;]+/g,"")+";UNTIL="+until]};
      if (!remove) {
        if (master.attendees?.length || master.attachments?.length || master.conferenceData || master.organizer?.self===false)
          throw new PublicError("Split meetings with guests, attachments or conferences in Google Calendar.");
        const changes = eventPatch({...event,
          start:{...event.start,timeZone:master.start.timeZone},
          end:{...event.end,timeZone:master.end.timeZone}},change);
        const {summary,description,location,visibility,transparency,colorId,reminders,extendedProperties} = master;
        const recurrence = [remainingRule];
        const copy = {summary,description,location,visibility,transparency,colorId,reminders,recurrence,extendedProperties,
          start:{...event.start,timeZone:master.start.timeZone},end:{...event.end,timeZone:master.end.timeZone},...changes};
        // Insert first so a rejected edit can never truncate the existing series.
        const future = await fetch(root+"?fields=id,etag",{method:"POST",headers:{...headers,"Content-Type":"application/json"},
          body:JSON.stringify(copy),redirect:"error",signal:AbortSignal.timeout(12000)});
        if (!future.ok) throw new PublicError("Google couldn’t create the future series. The original is unchanged.");
        const data = await future.json();
        created = data.id;
        createdTag = data.etag;
      }
    }
    const result = await fetch(masterURL,{method:remove && whole ? "DELETE" : "PATCH",
      headers:{...headers,"If-Match":master.etag,"Content-Type":"application/json"},body:JSON.stringify(patch),
      redirect:"error",signal:AbortSignal.timeout(10000)}).catch(()=>null);
    if (!result) throw new PublicError("Google did not confirm the change. Check both series in Google Calendar before retrying.");
    if (!result.ok && created && createdTag) {
      const rollback = await fetch(root+"/"+encodeURIComponent(created),{method:"DELETE",
        headers:{...headers,"If-Match":createdTag},redirect:"error",signal:AbortSignal.timeout(8000)}).catch(()=>null);
      if (!rollback?.ok) throw new PublicError("The new series was created but the original could not be shortened. Check Google Calendar.");
    }
    if (!result.ok) throw new PublicError(stale);
    return;
  }
  if (change.scope && change.scope!=="one" || event.recurringEventId && change.rule!==undefined)
    throw new PublicError("Select the series to change repetition.");
  const result = await fetch(url,{
    method:remove ? "DELETE" : "PATCH", redirect:"error", signal:AbortSignal.timeout(10000),
    headers:{...headers,"If-Match":event.etag,"Content-Type":"application/json"},
    body:remove ? undefined : JSON.stringify(eventPatch(event,change))
  });
  await result.body?.cancel();
  if ([404,410,412].includes(result.status)) throw new PublicError(stale);
  if (!result.ok) throw new PublicError("Google couldn’t change this event. Check your calendar permissions.");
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
    if (["events","target","create","update","delete","series"].includes(body.action)) {
      const family = Boolean(body.family);
      const source = family ? await rpc(actor,"family",{family:body.family}) : await rpc(actor,"own");
      const target: Target = family ? source?.shared : source?.personal;
      // Resolve ownership from the verified account, never from client flags.
      const rights = async ():Promise<Rights> => {
        const own = family ? await rpc(actor,"own") : source;
        return {actor,family,owner:Boolean(own?.owner && own.shared?.key===target.key)};
      };
      if (["create","update","delete","series"].includes(body.action)) {
        if (!target || target.key !== body.key) throw new PublicError("Calendar changed. Reopen this event before saving.");
        const bearer = await access(source);
        if (body.action!=="create") {
          if (body.action==="series") return json(await changeEvent(bearer,target,await rights(),body.event,false,true));
          await changeEvent(bearer,target,await rights(),body.event,body.action==="delete");
          return json({changed:true});
        }
        await insertEvent(bearer,target,actor,body.event,family);
        return json({created:true});
      }
      const destination = target ? {name:target.name,key:target.key,colour:target.colour} : null;
      if (!target || body.action === "target") return json({events:[],destination});
      const first = new Date(body.start), last = new Date(body.end);
      if (!(last > first && +last - +first <= 40 * 86400000)) return json({},400);
      try {
        const events = await sourceEvents(await access(source),target,first.toISOString(),last.toISOString(),await rights());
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
