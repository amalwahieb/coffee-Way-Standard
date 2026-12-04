// Coffee Way Standard: "Open in the xBloom app" link maker.
// A Cloudflare Worker. It holds a CWS-owned xBloom account (as secrets), saves a
// CWS recipe into that account and returns xBloom's own share link, which opens
// the recipe in the official xBloom app.
//
// Secrets to set in Cloudflare (Settings > Variables and Secrets, type Secret):
//   XBLOOM_EMAIL     the CWS xBloom account email
//   XBLOOM_PASSWORD  its password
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
    if (url.pathname === "/" && request.method === "GET") return reply({ ok: true, service: "cws-xbloom" }, 200, cors);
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
