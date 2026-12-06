// Coffee Way Standard: "Open in the xBloom app" link maker.
// A Cloudflare Worker. It holds a CWS-owned xBloom account (as secrets), saves a
// CWS recipe into that account and returns xBloom's own share link, which opens
// the recipe in the official xBloom app.
//
// Secrets to set in Cloudflare (Settings > Variables and Secrets, type Secret):
//   XBLOOM_EMAIL     the CWS xBloom account email
//   XBLOOM_PASSWORD  its password
//
//   FELLOW_EMAIL     the Fellow account email that owns your Aiden (optional)
//   FELLOW_PASSWORD  its password
//
// xBloom has no official API. This uses the same calls the xBloom app makes,
// as documented by several open-source projects. It can stop working if xBloom
// changes them.

const API = "https://client-api.xbloom.com/";
const ALLOWED_ORIGINS = ["https://amalwahieb.github.io"];
const XB_PUBLIC_KEY =
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC4LF40GZ72SdhMyl765K/i4nY5" +
  "CPcHz2Q1IKWKZ9S79xmK7G8pUhbVf4EZLvnNF1+9IvOFQUKV5Z7ZNNviqSpnql9" +
  "tAT+8+J/He0R7pcirvVSxgdr2i9V/C/gmqAEZ5qVTzRnd3uWdFoKzPdEBxP0Ipor" +
  "J1VBbCv90yBSOhVxO+QIDAQAB";
const HEADERS = {
  "Content-Type": "application/json",
  "Referer": "https://share-h5.xbloom.com/",
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
};
const PER_IP_PER_HOUR = 20;

let session = null;   // { memberId, token } kept while the Worker stays warm
let rsaKey = null;    // { n: BigInt, e: BigInt, k: bytes }
const hits = new Map();

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      // The iPhone (Scriptable) version runs the page without a web address, so its
      // requests arrive with Origin "null"; answer those with "*" so the phone accepts it.
      "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ((origin === "null" || !origin) ? "*" : ALLOWED_ORIGINS[0]),
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (url.pathname === "/" && request.method === "GET") return reply({ ok: true, service: "cws-xbloom", version: 7 }, 200, cors);
    if (url.pathname === "/hubstats" && request.method === "GET") {
      if (limited("stats:" + (request.headers.get("CF-Connecting-IP") || "x"))) return reply({ error: "too_many" }, 429, cors);
      try { return reply(await hubStats(url.searchParams), 200, cors); }
      catch (e) { return reply({ error: "hub_failed", detail: String(e && e.message) }, 502, cors); }
    }
    if (url.pathname === "/aiden" && request.method === "POST") return aidenRoute(request, env, origin, cors);
    // read-only check: signs in to Fellow and counts profiles on the Aiden, changes nothing
    // the brewers on the Fellow account, so the app can ask which one to send to
    if (url.pathname === "/aiden/devices" && request.method === "GET") {
      if (!env.FELLOW_EMAIL || !env.FELLOW_PASSWORD) return reply({ error: "not_configured" }, 503, cors);
      if (limited("devs:" + (request.headers.get("CF-Connecting-IP") || "x"))) return reply({ error: "too_many" }, 429, cors);
      try {
        fellow = null; await fellowLogin(env);
        return reply({ devices: fellow.devices.map((d) => ({ id: d.id, name: d.name, online: onlineOf(d.raw) })) }, 200, cors);
      } catch (e) { return reply({ error: "aiden_failed", detail: String(e && e.message).slice(0, 200) }, 502, cors); }
    }
    if (url.pathname === "/aiden/check" && request.method === "GET") {
      if (!env.FELLOW_EMAIL || !env.FELLOW_PASSWORD) return reply({ ok: false, step: "secrets", error: "FELLOW_EMAIL or FELLOW_PASSWORD missing" }, 200, cors);
      if (limited("check:" + (request.headers.get("CF-Connecting-IP") || "x"))) return reply({ error: "too_many" }, 429, cors);
      try {
        fellow = null; await fellowLogin(env);
        const list = await fellowCall("GET", "/devices/" + fellow.brewer + "/profiles", null, env);
        return reply({ ok: true, signedIn: true, aidenFound: true, profiles: Array.isArray(list) ? list.length : null,
          brewers: fellow.devices.map((d) => ({ name: d.name, online: onlineOf(d.raw), fields: Object.keys(d.raw || {}).slice(0, 60) })) }, 200, cors);
      } catch (e) { return reply({ ok: false, error: String(e && e.message).slice(0, 200) }, 200, cors); }
    }
    if (url.pathname !== "/xbloom" || request.method !== "POST") return reply({ error: "not_found" }, 404, cors);
    if (origin && !ALLOWED_ORIGINS.includes(origin) && origin !== "null") return reply({ error: "origin" }, 403, cors);
    if (!env.XBLOOM_EMAIL || !env.XBLOOM_PASSWORD) return reply({ error: "not_configured" }, 503, cors);

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (limited(ip)) return reply({ error: "too_many" }, 429, cors);

    let body;
    try { body = await request.json(); } catch { return reply({ error: "bad_json" }, 400, cors); }
    const recipe = clean(body && body.recipe);
    if (!recipe) return reply({ error: "bad_recipe" }, 400, cors);

    try {
      const link = await mint(recipe, env);
      return reply({ link }, 200, cors);
    } catch (e) {
      console.error("mint failed:", e && e.message);
      return reply({ error: "xbloom_failed" }, 502, cors);
    }
  },
};

function reply(obj, status, cors) {
  return new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

function limited(ip) {
  const now = Date.now(), hour = 3600000;
  const list = (hits.get(ip) || []).filter((t) => now - t < hour);
  list.push(now);
  hits.set(ip, list);
  return list.length > PER_IP_PER_HOUR;
}

// Accept only what a CWS recipe can contain, inside the xBloom's limits.
function clean(r) {
  if (!r || typeof r !== "object") return null;
  const num = (v, lo, hi) => (typeof v === "number" && isFinite(v) && v >= lo && v <= hi ? v : null);
  const name = String(r.name || "CWS recipe").replace(/[^A-Za-z0-9 .,:()+\-]/g, "").slice(0, 40) || "CWS recipe";
  const dose = num(r.dose, 5, 31), ratio = num(r.ratio, 8, 25), grind = num(r.grind, 1, 80);
  const model = r.model === 2 ? 2 : 1;
  if (dose === null || ratio === null || grind === null || !Array.isArray(r.pours)) return null;
  if (r.pours.length < 1 || r.pours.length > 10) return null;
  const pours = [];
  for (let i = 0; i < r.pours.length; i++) {
    const p = r.pours[i] || {};
    const volume = num(p.volume, 1, 600), temp = num(p.temp, 40, 95), flow = num(p.flow, 3, 3.5), pause = num(p.pause, 0, 600);
    const pattern = [1, 2, 3].includes(p.pattern) ? p.pattern : 2;
    if (volume === null || temp === null || flow === null || pause === null) return null;
    pours.push({ volume, temp, flow, pause, pattern });
  }
  return { name, dose, ratio, grind, model, pours };
}

async function mint(r, env) {
  const payload = {
    theName: r.name,
    theColor: "#C9D5B8",
    dose: r.dose,
    grandWater: r.ratio,
    grinderSize: Math.round(r.grind),
    isSetGrinderSize: 1,
    rpm: 120,
    cupType: 2,
    adaptedModel: r.model,
    bypassTemp: 85,
    bypassVolume: 0,
    isEnableBypassWater: 2,
    subSetType: 2,
    theSubsetId: 0,
    appPlace: [4],
    isShortcuts: 2,
    pourCount: r.pours.length,
    pourDataJSONStr: JSON.stringify(r.pours.map((p, i) => ({
      theName: i === 0 ? "Bloom" : "Pour " + (i + 1),
      volume: p.volume,
      temperature: p.temp,
      flowRate: p.flow,
      pattern: p.pattern,
      pausing: p.pause,
      isEnableVibrationBefore: 2,
      isEnableVibrationAfter: 2,
    }))),
  };
  // xBloom checks that the pours add up exactly to dose x ratio. Make the last pour
  // absorb the difference: first at the recipe's own ratio, then at the nearest whole
  // ratio with whole millilitres.
  const fit = (ratio) => {
    const pours = JSON.parse(payload.pourDataJSONStr);
    const target = Math.round(r.dose * ratio * 10) / 10;
    const others = pours.slice(0, -1).reduce((t, p) => t + p.volume, 0);
    const last = Math.round((target - others) * 10) / 10;
    if (last < 5) return null;
    pours[pours.length - 1].volume = last;
    return { ...payload, grandWater: ratio, pourDataJSONStr: JSON.stringify(pours) };
  };
  const tries = [fit(r.ratio), fit(Math.round(r.ratio))].filter(Boolean);
  let added = null;
  for (let t = 0; t < tries.length; t++) {
    const water = JSON.parse(tries[t].pourDataJSONStr).reduce((x, p) => x + p.volume, 0);
    added = await authed("tuRecipeAdd.tuhtml", tries[t], env);
    if ((!added || added.result !== "success") && t === 0) { session = null; added = await authed("tuRecipeAdd.tuhtml", tries[t], env); }
    if (added && added.result === "success" && added.tableId) { console.log("add ok: ratio " + tries[t].grandWater + ", water " + water + "ml"); break; }
    console.error("add attempt " + (t + 1) + " refused (ratio " + tries[t].grandWater + ", water " + water + "ml):", added && added.result, "|", added && added.info);
  }
  if (!added || added.result !== "success" || !added.tableId) throw new Error("add: " + (added && added.result) + " | " + (added && added.info));
  const listed = await authed("tuMyTeaRecipeCreated.tuhtml", { pageNumber: 1, countPerPage: 30, adaptedModel: r.model }, env);
  const row = ((listed && listed.list) || []).find((x) => String(x.tableId) === String(added.tableId));
  if (!row || typeof row.shareRecipeLink !== "string" || row.shareRecipeLink.indexOf("https://share-h5.xbloom.com/") !== 0)
    throw new Error("no share link");
  return row.shareRecipeLink;
}

async function login(env) {
  const res = await fetch(API + "tMemberLogin.thtml", {
    method: "POST", headers: HEADERS,
    body: JSON.stringify({ email: env.XBLOOM_EMAIL, password: env.XBLOOM_PASSWORD, jpushId: "",
      interfaceVersion: 20240918, skey: "testskey", phoneType: "Android", clientType: 2, languageType: 1 }),
  });
  const j = await res.json();
  if (!j || j.result !== "success" || !j.token || !j.member) throw new Error("login");
  session = { memberId: j.member.tableId, token: j.token };   // token is used verbatim, never decoded
}

async function authed(endpoint, fields, env) {
  if (!session) await login(env);
  const body = { ...fields, interfaceVersion: 20240918, skey: "testskey", phoneType: "Android", clientType: 2,
    languageType: 1, memberId: session.memberId, token: session.token };
  const res = await fetch(API + endpoint, { method: "POST", headers: HEADERS, body: JSON.stringify(await rsaEncrypt(JSON.stringify(body))) });
  return res.json();
}

// RSA PKCS#1 v1.5 encryption in 117-byte blocks with xBloom's public key, base64 of the joined blocks.
async function rsaEncrypt(text) {
  if (!rsaKey) {
    const der = Uint8Array.from(atob(XB_PUBLIC_KEY), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("spki", der, { name: "RSA-OAEP", hash: "SHA-1" }, true, ["encrypt"]);
    const jwk = await crypto.subtle.exportKey("jwk", key);
    const n = b64urlToBigInt(jwk.n), e = b64urlToBigInt(jwk.e);
    rsaKey = { n, e, k: Math.ceil(n.toString(16).length / 2) };
  }
  const { n, e, k } = rsaKey;
  const data = new TextEncoder().encode(text);
  const out = [];
  for (let i = 0; i < data.length; i += k - 11) {
    const m = data.slice(i, i + k - 11);
    const ps = new Uint8Array(k - 3 - m.length);
    crypto.getRandomValues(ps);
    for (let j = 0; j < ps.length; j++) while (ps[j] === 0) ps[j] = crypto.getRandomValues(new Uint8Array(1))[0];
    const em = new Uint8Array(k);
    em[1] = 2; em.set(ps, 2); em.set(m, 3 + ps.length);
    const c = modPow(bytesToBigInt(em), e, n);
    out.push(bigIntToBytes(c, k));
  }
  const all = new Uint8Array(out.length * k);
  out.forEach((b, i) => all.set(b, i * k));
  let s = "";
  for (let i = 0; i < all.length; i++) s += String.fromCharCode(all[i]);
  return btoa(s);
}
function b64urlToBigInt(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  let h = ""; for (let i = 0; i < b.length; i++) h += b.charCodeAt(i).toString(16).padStart(2, "0");
  return BigInt("0x" + h);
}
function bytesToBigInt(a) { let h = ""; for (const x of a) h += x.toString(16).padStart(2, "0"); return BigInt("0x" + (h || "0")); }
function bigIntToBytes(v, len) { let h = v.toString(16); h = h.padStart(len * 2, "0"); const a = new Uint8Array(len); for (let i = 0; i < len; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
function modPow(b, e, m) { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; e >>= 1n; b = (b * b) % m; } return r; }

// ---- Read-only statistics from xBloom's public community catalogue (no login, no account use) ----
const HUB = "https://collective-api.xbloom.com";
async function hubPost(path, body) {
  const res = await fetch(HUB + path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
  const j = await res.json();
  if (!j || j.code !== 200) throw new Error("hub " + path + " " + (j && j.code) + " " + (j && j.msg));
  return j.data;
}
const med = (a) => { const b = a.filter((x) => typeof x === "number" && isFinite(x)).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : Math.round(((b[m - 1] + b[m]) / 2) * 100) / 100; };
const q = (a, p) => { const b = a.filter((x) => typeof x === "number" && isFinite(x)).sort((x, y) => x - y); if (!b.length) return null; return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
const procKey = (p) => { const s = (Array.isArray(p) ? p.join(" ") : String(p || "")).toLowerCase(); if (!s) return "unknown"; if (s.includes("decaf")) return "decaf"; if (s.includes("anaerob") || s.includes("carbonic")) return "anaerobic"; if (s.includes("infus") || s.includes("co-ferm") || s.includes("coferm")) return "co-ferment"; if (s.includes("honey")) return "honey"; if (s.includes("natural") || s.includes("dry")) return "natural"; if (s.includes("wash") || s.includes("wet")) return "washed"; return "other"; };
function summarise(rows) {
  return { n: rows.length, ratio: [q(rows.map((r) => r.grandWater), 0.25), med(rows.map((r) => r.grandWater)), q(rows.map((r) => r.grandWater), 0.75)],
    grind: [q(rows.map((r) => r.grinderSize), 0.25), med(rows.map((r) => r.grinderSize)), q(rows.map((r) => r.grinderSize), 0.75)],
    dose: med(rows.map((r) => r.dose)), pours: med(rows.map((r) => r.pourCount)), rpm: med(rows.map((r) => r.rpm)) };
}
async function hubStats(params) {
  const part = params.get("part") || "list";
  const machine = params.get("machine") === "original" ? "J20" : "J15";
  if (part === "list") {
    const rows = []; let total = 0;
    for (let page = 1; page <= 45; page++) {
      const d = await hubPost("/communityRecipe/index/page", { pageIndex: page, pageSize: 100, recipeType: 1 });
      total = d.total || total; (d.list || []).forEach((r) => rows.push(r));
      if (!d.list || !d.list.length || page >= (d.totalPage || 0)) break;
    }
    const out = { total, fetched: rows.length, machines: {}, cupTypes: {} };
    rows.forEach((r) => { out.machines[r.model] = (out.machines[r.model] || 0) + 1; out.cupTypes[r.cupType] = (out.cupTypes[r.cupType] || 0) + 1; });
    for (const m of Object.keys(out.machines)) {
      const mr = rows.filter((r) => r.model === m && r.grandWater > 11);  // ratio above 1:11 = hot recipes
      const iced = rows.filter((r) => r.model === m && r.grandWater > 0 && r.grandWater <= 11);
      const g = { all_hot: summarise(mr), iced_or_strong: summarise(iced), byRoast: {}, byProcess: {} };
      [1, 2, 3, 4, 5].forEach((k) => { g.byRoast[k] = summarise(mr.filter((r) => r.roast === k)); });
      ["washed", "natural", "honey", "anaerobic", "co-ferment", "decaf", "other", "unknown"].forEach((k) => { g.byProcess[k] = summarise(mr.filter((r) => procKey(r.process) === k)); });
      out[m] = g;
    }
    return out;
  }
  // part=detail&page=N: 40 recipes from list page N with their pour plans (temperatures, bloom, pauses)
  const page = Math.max(1, Math.min(200, parseInt(params.get("page") || "1", 10) || 1));
  const d = await hubPost("/communityRecipe/index/page", { pageIndex: page, pageSize: 40, recipeType: 1, machineList: [machine] });
  const list = d.list || [];
  const rows = await Promise.all(list.map(async (r) => {
    try {
      const det = await hubPost("/communityRecipe/recipe/detail", { id: r.communityRecipeId, type: 1 });
      const p = det.pourList || [];
      return [r.roast || 0, procKey(r.process), r.grandWater, r.dose, r.grinderSize, p.length, p.map((x) => Math.round(x.temperature)).join("/"),
        p.length ? Math.round(p[0].volume) : null, p.length ? Math.round(p[0].pausing) : null, Math.round(p.reduce((t, x) => t + (x.pausing || 0), 0)), r.cupType];
    } catch (e) { return null; }
  }));
  return { machine, page, columns: "roast,process,ratio,dose,grind,pours,temps,bloomMl,bloomPauseS,totalPauseS,cupType", rows: rows.filter(Boolean) };
}

// ---------------------------------------------------------------------------
// Fellow Aiden: save a CWS recipe as a profile on the owner's Aiden and return
// Fellow's own brew.link share link. Fellow has no official API; these are the
// calls the Fellow app makes, as used by the open-source fellow-aiden library
// (github.com/9b/fellow-aiden). They can stop working if Fellow changes them.
// Only one CWS profile is kept on the Aiden: the previous one is removed first,
// so the brewer's profile list does not fill up.
const FELLOW = "https://l8qtmnc692.execute-api.us-west-2.amazonaws.com/v1";
const FELLOW_UA = { "User-Agent": "Fellow/5 CFNetwork/1568.300.101 Darwin/24.2.0", "Content-Type": "application/json" };
let fellow = null; // { token, brewer }

async function aidenRoute(request, env, origin, cors) {
  if (origin && !ALLOWED_ORIGINS.includes(origin) && origin !== "null") return reply({ error: "origin" }, 403, cors);
  if (!env.FELLOW_EMAIL || !env.FELLOW_PASSWORD) return reply({ error: "not_configured" }, 503, cors);
  if (limited("aiden:" + (request.headers.get("CF-Connecting-IP") || "unknown"))) return reply({ error: "too_many" }, 429, cors);
  let body;
  try { body = await request.json(); } catch { return reply({ error: "bad_json" }, 400, cors); }
  const prof = cleanAiden(body && body.profile);
  if (!prof) return reply({ error: "bad_recipe" }, 400, cors);
  try {
    const deviceId = typeof (body && body.device) === "string" ? body.device.slice(0, 80) : "";
    return reply(await aidenMint(prof, env, deviceId), 200, cors);
  } catch (e) {
    console.error("aiden failed:", e && e.message);
    return reply({ error: "aiden_failed", detail: String(e && e.message).slice(0, 200) }, 502, cors);
  }
}

// The Aiden's own limits (from the fellow-aiden library's profile checks).
function cleanAiden(r) {
  if (!r || typeof r !== "object") return null;
  const half = (v, lo, hi) => (typeof v === "number" && isFinite(v) && v >= lo && v <= hi && Math.round(v * 2) === v * 2 ? v : null);
  const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
  const title = ("CWS " + String(r.title || "recipe")).replace(/[^A-Za-z0-9 !@#$%&*+?\/.,:)(-]/g, "").replace(/ +/g, " ").trim().slice(0, 50);
  const ratio = half(r.ratio, 14, 20), bloomRatio = half(r.bloomRatio, 1, 3), bloomDuration = int(r.bloomDuration, 1, 120);
  const bloomTemperature = half(r.bloomTemperature, 50, 99), n = int(r.pulses, 1, 10), gap = int(r.interval, 5, 60);
  const temps = Array.isArray(r.temps) ? r.temps.map((t) => half(t, 50, 99)) : [];
  if ([ratio, bloomRatio, bloomDuration, bloomTemperature, n, gap].includes(null)) return null;
  if (temps.length !== n || temps.includes(null)) return null;
  return {
    profileType: 0, title, ratio,
    bloomEnabled: true, bloomRatio, bloomDuration, bloomTemperature,
    ssPulsesEnabled: true, ssPulsesNumber: n, ssPulsesInterval: gap, ssPulseTemperatures: temps,
    batchPulsesEnabled: true, batchPulsesNumber: n, batchPulsesInterval: gap, batchPulseTemperatures: temps,
  };
}

async function fellowCall(method, path, body, env, retry) {
  if (!fellow) await fellowLogin(env);
  const res = await fetch(FELLOW + path, { method, headers: { ...FELLOW_UA, Authorization: "Bearer " + fellow.token }, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401 && !retry) { fellow = null; return fellowCall(method, path, body, env, true); }
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw new Error(method + " " + path.split("/").slice(0, 3).join("/") + ": " + res.status + " " + text.slice(0, 120));
  return data;
}

async function fellowLogin(env) {
  const res = await fetch(FELLOW + "/auth/login", { method: "POST", headers: FELLOW_UA, body: JSON.stringify({ email: env.FELLOW_EMAIL, password: env.FELLOW_PASSWORD }) });
  const data = await res.json().catch(() => ({}));
  if (!data.accessToken) throw new Error("login: Fellow did not accept the email or password");
  const dev = await fetch(FELLOW + "/devices?dataType=real", { headers: { ...FELLOW_UA, Authorization: "Bearer " + data.accessToken } }).then((r) => r.json());
  if (!Array.isArray(dev) || !dev[0] || !dev[0].id) throw new Error("login: no Aiden found on this Fellow account");
  fellow = { token: data.accessToken, brewer: dev[0].id, devices: dev.filter((d) => d && d.id).map((d) => ({ id: String(d.id), name: String(d.displayName || "Aiden").slice(0, 40), raw: d })) };
}

async function aidenMint(prof, env, deviceId) {
  if (!fellow) await fellowLogin(env);
  const dev = fellow.devices.find((d) => d.id === deviceId) || fellow.devices[0];
  const base = "/devices/" + dev.id + "/profiles";
  // remove the previous CWS profile(s) so the Aiden keeps only the latest one
  try {
    const list = await fellowCall("GET", base, null, env);
    for (const p of Array.isArray(list) ? list : []) {
      if (p && p.id && typeof p.title === "string" && p.title.indexOf("CWS ") === 0 && !p.deletedAt) await fellowCall("DELETE", base + "/" + p.id, null, env).catch(() => {});
    }
  } catch (e) { console.error("aiden list:", e && e.message); }
  const made = await fellowCall("POST", base, prof, env);
  if (!made || !made.id) throw new Error("create: no profile id");
  const share = await fellowCall("POST", base + "/" + made.id + "/share", null, env);
  if (!share || !share.link) throw new Error("share: no link");
  return { link: share.link, title: prof.title, device: dev.name };
}

// Fellow's device record has no documented "online" field; use one if it is there.
function onlineOf(d) {
  if (!d || typeof d !== "object") return null;
  for (const k of ["isOnline", "online", "connected", "isConnected"]) if (typeof d[k] === "boolean") return d[k];
  return null;
}
