/* Les rappels app fermée : un petit programme gratuit chez Cloudflare.
 *
 * Il garde, pour chaque compte, le calendrier des rappels (les jours en clair,
 * les textes chiffrés par les appareils) et l'adresse d'envoi des téléphones.
 * Le matin, il envoie les textes du jour, qu'il ne peut pas lire. Il n'a aucun
 * accès aux fiches ni à la base de Firebase : il vérifie seulement la signature
 * de Google sur le jeton de connexion, pour savoir à qui il parle.
 *
 * Il prévient aussi, sur le moment, qu'une demande de partage attend. */
const LATE = 2;               // un matin manqué (panne) est rattrapé pendant deux jours
const PUSHES = 8;             // par minute : la formule gratuite limite le calcul (10 ms) et les requêtes (50)
const CALLS = 45;
const MAX_SUBS = 10, MAX_DAYS = 300, MAX_TEXT = 3800, MAX_BODY = 600000;
const SHARES = 20;            // notifications de partage par jour et par expéditeur
const PER_MINUTE = 30, PER_DAY = 500;   // demandes par compte ; l'app en fait quelques-unes par jour
const FORGET = 400;           // jours sans nouvelles d'un compte avant d'oublier ses rappels
const HOUR = 9, ZONE = "Europe/Paris";
// Le texte affiché est écrit dans sw.js : l'expéditeur ne choisit rien.
const SHARE_MARK = "lapse-partage";
const DAY = /^\d{4}-\d\d-\d\d$/, NAME = /^[A-Za-z0-9_-]{1,64}$/;
const GOOGLE = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
// Seulement les vrais services de notification : l'adresse vient du téléphone,
// et ce programme ne doit pas pouvoir être envoyé frapper ailleurs.
const HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

const web = (url, o) => fetch(url, o);
const utf = new TextEncoder();
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const join = (...l) => {
  const out = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let at = 0;
  l.forEach((x) => { out.set(x, at); at += x.length; });
  return out;
};

/* ------------------------------------------------------------ qui parle ? */
let keys = null, keysUntil = 0;
async function whoIs(token, env, get = web) {
  const p = String(token || "").split(".");
  if (p.length !== 3) return null;
  let head, body;
  try { head = JSON.parse(new TextDecoder().decode(bytes(p[0]))); body = JSON.parse(new TextDecoder().decode(bytes(p[1]))); } catch (e) { return null; }
  const now = Date.now() / 1000;
  if (head.alg !== "RS256" || body.aud !== env.PROJET || body.iss !== "https://securetoken.google.com/" + env.PROJET) return null;
  if (!(body.exp > now) || !(body.iat <= now + 60) || typeof body.sub !== "string" || !body.sub || body.sub.length > 128) return null;
  if (!keys || Date.now() > keysUntil || !keys.some((k) => k.kid === head.kid)) {
    const r = await get(GOOGLE);
    if (!r.ok) throw new Error("clés de Google");
    keys = (await r.json()).keys; keysUntil = Date.now() + 36e5;
  }
  const k = keys.find((x) => x.kid === head.kid);
  if (!k) return null;
  const key = await crypto.subtle.importKey("jwk", { kty: k.kty, n: k.n, e: k.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(p[2]), utf.encode(p[0] + "." + p[1])) ? body.sub : null;
}

/* ------------------------------------------------- ce que l'app demande */
export function goodSub(s) {
  if (!s || typeof s.endpoint !== "string" || s.endpoint.length > 1000) return false;
  try {
    if (bytes(s.p256dh).length !== 65 || bytes(s.auth).length !== 16) return false;
    const u = new URL(s.endpoint);
    return u.protocol === "https:" && !u.port && !u.username && HOSTS.some((h) => h.test(u.hostname));
  } catch (e) { return false; }
}
export function parisNow(d = new Date()) {
  const s = new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE, dateStyle: "short", timeStyle: "short" }).format(d);
  return { day: s.slice(0, 10), hour: +s.slice(11, 13) };
}
function shift(iso, n) {
  const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/* Une demande de plus pour ce compte, si ses limites le permettent. Une demande
   refusée n'écrit rien. Les effacements ne passent pas ici : retirer un
   téléphone ou supprimer son compte doit toujours marcher. */
async function allowed(db, uid, today) {
  const row = await db.prepare("INSERT INTO requetes (uid, minute, m, jour, n) VALUES (?1, ?2, 1, ?3, 1) ON CONFLICT (uid) DO UPDATE SET m=CASE WHEN minute=?2 THEN m+1 ELSE 1 END, minute=?2, n=CASE WHEN jour=?3 THEN n+1 ELSE 1 END, jour=?3 WHERE (minute<>?2 OR m<?4) AND (jour<>?3 OR n<?5) RETURNING n")
    .bind(uid, Math.floor(Date.now() / 60000), today, PER_MINUTE, PER_DAY).first();
  return !!row;
}
async function answer(req, env, who, ctx, tools) {
  const path = new URL(req.url).pathname, db = env.DB, today = parisNow().day;
  const uid = await who((req.headers.get("Authorization") || "").replace(/^Bearer /, ""), env);
  if (!uid) return 401;

  // Les compteurs du jour restent jusqu'au lendemain : les effacer ici remettrait les limites à zéro.
  if (req.method === "DELETE" && path === "/compte") {
    await db.batch([db.prepare("DELETE FROM appareils WHERE uid=?").bind(uid), db.prepare("DELETE FROM comptes WHERE uid=?").bind(uid)]);
    return 204;
  }
  if (req.method === "DELETE" && path.startsWith("/appareil/")) {
    await db.prepare("DELETE FROM appareils WHERE uid=? AND id=?").bind(uid, path.slice(10)).run();
    return 204;
  }
  if (req.method !== "PUT") return 404;
  if (!await allowed(db, uid, today)) return 429;
  if (+(req.headers.get("Content-Length") || 0) > MAX_BODY) return 413;
  const text = await req.text();
  if (text.length > MAX_BODY) return 413;
  let v; try { v = JSON.parse(text); } catch (e) { return 400; }
  if (!v || typeof v !== "object") return 400;

  if (path === "/calendrier") {
    const days = v.days, l = days && typeof days === "object" && !Array.isArray(days) ? Object.keys(days).sort() : null;
    if (!l || l.length > MAX_DAYS || !l.every((d) => DAY.test(d) && typeof days[d] === "string" && days[d].length <= MAX_TEXT)) return 400;
    // « fait » n'est pas touché : un jour déjà envoyé ne repart pas.
    await db.prepare("INSERT INTO comptes (uid, jours, prochain, fait, vu) VALUES (?1, ?2, ?3, '', ?4) ON CONFLICT (uid) DO UPDATE SET jours=?2, prochain=?3, vu=?4")
      .bind(uid, JSON.stringify(days), l[0] || "9999", today).run();
    return 204;
  }
  // La bienvenue : une notification à cet appareil, dix secondes plus
  // tard, le temps de fermer l'app.
  if (path === "/essai") {
    if (typeof v.texte !== "string" || !v.texte || v.texte.length > MAX_TEXT) return 400;
    const sub = await db.prepare("SELECT endpoint, p256dh, auth FROM appareils WHERE uid=? AND id=?").bind(uid, String(v.id)).first();
    if (!sub) return 404;
    ctx.waitUntil((async () => {
      await new Promise((r) => setTimeout(r, tools.wait));
      const code = await post(sub, v.texte, await signer(env), tools.get);
      if (code < 200 || code > 299) console.error("essai raté :", code);
    })());
    return 202;
  }
  // Un partage attend : tous les appareils de l'autre compte sont prévenus. La
  // réponse est la même qu'il en ait ou non, et part avant de les chercher.
  if (path === "/partage") {
    if (typeof v.a !== "string" || !v.a || v.a.length > 128 || v.a === uid) return 400;
    const { n } = await db.prepare("INSERT INTO envois (uid, jour, n) VALUES (?1, ?2, 1) ON CONFLICT (uid) DO UPDATE SET n=CASE WHEN jour=?2 THEN n+1 ELSE 1 END, jour=?2 RETURNING n").bind(uid, today).first();
    if (n > SHARES) return 429;
    ctx.waitUntil((async () => {
      const subs = (await db.prepare("SELECT endpoint, p256dh, auth FROM appareils WHERE uid=? ORDER BY vu DESC LIMIT ?").bind(v.a, PUSHES).all()).results.filter(goodSub);
      if (!subs.length) return;
      const sign = await signer(env);
      await Promise.all(subs.map(async (sub) => {
        const code = await post(sub, SHARE_MARK, sign, tools.get);
        if (code === 404 || code === 410) await db.prepare("DELETE FROM appareils WHERE endpoint=?").bind(sub.endpoint).run();
        else if (code < 200 || code > 299) console.error("partage non annoncé :", code);
      }));
    })().catch((e) => console.error("partage non annoncé :", e.name)));
    return 202;
  }
  if (path === "/appareil") {
    if (!NAME.test(v.id || "") || !goodSub(v)) return 400;
    // Un téléphone ne sonne que pour le compte qui y est ouvert, et une seule fois.
    await db.batch([
      db.prepare("DELETE FROM appareils WHERE endpoint=? OR (uid=? AND id=?)").bind(v.endpoint, uid, v.id),
      db.prepare("INSERT INTO appareils (uid, id, endpoint, p256dh, auth, vu) VALUES (?,?,?,?,?,?)").bind(uid, v.id, v.endpoint, v.p256dh, v.auth, Date.now()),
      db.prepare("DELETE FROM appareils WHERE uid=?1 AND id NOT IN (SELECT id FROM appareils WHERE uid=?1 ORDER BY vu DESC LIMIT " + MAX_SUBS + ")").bind(uid)
    ]);
    return 204;
  }
  return 404;
}

/* --------------------------------------------- la notification elle-même
   Le chiffrement demandé par les navigateurs (RFC 8291) et la signature de
   l'expéditeur (RFC 8292). Il s'ajoute au nôtre. */
async function hkdf(salt, secret, info, n) {
  const k = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, n * 8));
}
async function wrap(sub, text) {
  const theirs = bytes(sub.p256dh), curve = { name: "ECDH", namedCurve: "P-256" };
  const mine = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", mine.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, curve, false, []) }, mine.privateKey, 256));
  const ikm = await hkdf(bytes(sub.auth), shared, join(utf.encode("WebPush: info\0"), theirs, pub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, utf.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, ikm, utf.encode("Content-Encoding: nonce\0"), 12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(utf.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, 65]), pub, data);
}
async function signer(env) {
  const pub = bytes(env.CLE_PUBLIQUE), seen = {};
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: env.CLE_RAPPELS.trim(), x: b64(pub.slice(1, 33)), y: b64(pub.slice(33)) }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return (aud) => seen[aud] || (seen[aud] = (async () => {
    const t = [{ typ: "JWT", alg: "ES256" }, { aud, exp: Math.floor(Date.now() / 1000) + 43200, sub: env.SITE }].map((x) => b64(utf.encode(JSON.stringify(x)))).join(".");
    return "vapid t=" + t + "." + b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf.encode(t))) + ", k=" + env.CLE_PUBLIQUE;
  })());
}

async function post(sub, text, sign, get) {
  try {
    const r = await get(sub.endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(10000), body: await wrap(sub, text),
      headers: { Authorization: await sign(new URL(sub.endpoint).origin), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "172800", Urgency: "normal" } });
    return r.status;
  } catch (e) { return 0; }
}

/* ---------------------------------------------------------- chaque minute,
   le matin : une petite fournée, jusqu'à ce que tout soit parti. */
export async function send(env, today, get = web) {
  const db = env.DB, n = { comptes: 0, envoyes: 0, echecs: 0, retires: 0 };
  const due = (await db.prepare("SELECT uid FROM comptes WHERE prochain<=? ORDER BY prochain LIMIT ?").bind(today, PUSHES).all()).results;
  if (!due.length) return n;
  const sign = await signer(env); let calls = 0;
  for (const { uid } of due) {
    if (n.envoyes + n.echecs + n.retires >= PUSHES) break;
    const [t, s] = await db.batch([
      db.prepare("SELECT j.value AS texte FROM comptes c, json_each(c.jours) j WHERE c.uid=?1 AND j.key<=?2 AND j.key>=?3 AND j.key>c.fait ORDER BY j.key").bind(uid, today, shift(today, -LATE)),
      db.prepare("SELECT id, endpoint, p256dh, auth FROM appareils WHERE uid=?").bind(uid)
    ]);
    // On note le jour comme fait avant d'envoyer : jamais deux fois le même rappel.
    const mine = await db.prepare("UPDATE comptes SET fait=?2, jours=(SELECT json_group_object(key, value) FROM json_each(comptes.jours) WHERE key>?2), prochain=coalesce((SELECT min(key) FROM json_each(comptes.jours) WHERE key>?2), '9999') WHERE uid=?1 AND prochain<=?2").bind(uid, today).run();
    if (!mine.meta.changes || !t.results.length) continue;
    n.comptes += 1;
    await Promise.all(s.results.filter(goodSub).map(async (sub) => {
      for (const { texte } of t.results) {
        for (let k = 0; ; k++) {
          if (calls >= CALLS) { n.echecs += 1; return; }
          calls += 1;
          const code = await post(sub, texte, sign, get);
          if (code >= 200 && code < 300) { n.envoyes += 1; break; }
          // 404 et 410 : l'app a été retirée du téléphone, ou les notifications coupées.
          if (code === 404 || code === 410) { n.retires += 1; await db.prepare("DELETE FROM appareils WHERE endpoint=?").bind(sub.endpoint).run(); return; }
          if (k >= 1 || (code && code !== 429 && code < 500)) { n.echecs += 1; console.error("envoi raté :", code); break; }
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }));
  }
  return n;
}
export async function forget(env, today) {
  const old = shift(today, -FORGET);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM appareils WHERE uid IN (SELECT uid FROM comptes WHERE vu<?)").bind(old),
    env.DB.prepare("DELETE FROM comptes WHERE vu<?").bind(old),
    env.DB.prepare("DELETE FROM envois WHERE jour<?").bind(today),
    env.DB.prepare("DELETE FROM requetes WHERE jour<?").bind(today)
  ]);
}

export function make(who, tools = { get: web, wait: 10000 }) {
  return {
    async fetch(req, env, ctx) {
      const from = req.headers.get("Origin"), ok = from === new URL(env.SITE).origin || (env.ORIGINE_ESSAI && from === env.ORIGINE_ESSAI);
      const h = ok ? { "Access-Control-Allow-Origin": from, "Access-Control-Allow-Methods": "PUT, DELETE", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400", Vary: "Origin" } : {};
      if (req.method === "OPTIONS") return new Response(null, { status: ok ? 204 : 403, headers: h });
      let status;
      try { status = await answer(req, env, who, ctx, tools); } catch (e) { console.error("demande ratée :", e.name); status = 500; }
      return new Response(null, { status, headers: h });
    },
    async scheduled(event, env) {
      const now = parisNow(new Date(event.scheduledTime));
      if (now.hour < HOUR) return;
      const n = await send(env, now.day);
      if (n.comptes) console.log("rappels du", now.day, JSON.stringify(n));
      if (now.hour === HOUR && new Date(event.scheduledTime).getUTCMinutes() === 59) await forget(env, now.day);
    }
  };
}
export { whoIs, wrap, signer };
export default make(whoIs);
