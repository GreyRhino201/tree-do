import webpush from "npm:web-push@3.6.7";

const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const url = Deno.env.get("SUPABASE_URL")! + "/rest/v1/rpc/tree_do_delivery";
const allowed = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
const subject = "https://greyrhino201.github.io/tree-do/";

Deno.serve(async req => {
  const secret = req.headers.get("x-tree-token");
  if (req.method !== "POST" || !secret || !/^[0-9a-f]{64}$/.test(secret))
    return new Response(null, {status: 403});
  async function rpc(action: string, data?: unknown) {
    const response = await fetch(url, {
      method: "POST", headers: {apikey: service, Authorization: "Bearer " + service, "Content-Type":"application/json"},
      body: JSON.stringify({secret, action, data})
    });
    if (!response.ok) throw new Error("Delivery request denied");
    return response.json();
  }
  try {
    const {keys, batch} = await rpc("claim");
    if (!keys) {
      const pair = webpush.generateVAPIDKeys();
      // Confirm that both VAPID signing and payload encryption work in this runtime.
      webpush.generateRequestDetails({endpoint:"https://fcm.googleapis.com/fcm/send/test",
        keys:{p256dh: webpush.generateVAPIDKeys().publicKey,auth:"AAAAAAAAAAAAAAAAAAAAAA"}},
        "test", {vapidDetails:{subject,...pair}});
      await rpc("init", pair);
      return Response.json({initialized:true});
    }
    const sent: string[] = [], gone: string[] = [];
    await Promise.all(batch.map(async ({id,subscription,message}) => {
      try {
        const ep = new URL(subscription.endpoint);
        if (!allowed.test(ep.hostname) || ep.protocol !== "https:" || ep.port || ep.username || ep.password) return;
        const request = webpush.generateRequestDetails(subscription, JSON.stringify({message,id}), {
          TTL: 900, vapidDetails:{subject,...keys}
        });
        const response = await fetch(ep, {method:"POST", headers:request.headers, body:request.body,
          redirect:"error", signal:AbortSignal.timeout(8000)});
        await response.body?.cancel();
        if (response.ok) sent.push(id);
        if ([404,410].includes(response.status)) gone.push(id);
      } catch { /* The next scheduled run retries transient delivery failures. */ }
    }));
    if (batch.length) await rpc("finish", {sent,gone});
    return Response.json({delivered:sent.length, expired:gone.length});
  } catch {
    return new Response("Delivery unavailable", {status:403});
  }
});
