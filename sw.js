/* Lapse hors ligne.
 *
 * Le réseau d'abord, toujours : une mise à jour publiée arrive à la visite
 * suivante sans rien faire. La copie gardée ne sert que quand le réseau ne
 * répond pas. Les bibliothèques venues d'un CDN (polices, PDF.js, Tesseract)
 * ne changent jamais à une adresse donnée : pour elles, la copie d'abord.
 */
var CACHE = "lapse-v20";
var SHELL = ["./", "index.html", "runtime-local.js", "compte-config.js", "runtime-online.js", "photo-ticket.js", "scan-local.js",
             "lib/firebase-app-compat.js", "lib/firebase-auth-compat.js", "lib/firebase-firestore-compat.js", "manifest.webmanifest",
             "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png", "confidentialite.html",
             "demarrage-clair-1.webp", "demarrage-sombre-1.webp"];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(SHELL); })
      .catch(function () { /* hors ligne à l'installation : on réessaiera */ })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function keep(request, response) {
  if (response && (response.ok || response.type === "opaque")) {
    var copy = response.clone();
    caches.open(CACHE).then(function (c) { c.put(request, copy); }).catch(function () {});
  }
  return response;
}

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // Le logo de démarrage : la copie d'abord, pour tourner dès l'ouverture. Une
  // nouvelle version change de numéro.
  var fixe = /\/demarrage-[a-z]+-\d+\.webp$/.test(url.pathname);
  if (url.origin === self.location.origin && !fixe) {
    e.respondWith(
      fetch(req).then(function (res) { return keep(req, res); })
        .catch(function () {
          return caches.match(req, { ignoreSearch: true }).then(function (hit) {
            return hit || (req.mode === "navigate" ? caches.match("index.html") : Response.error());
          });
        })
    );
    return;
  }
  e.respondWith(
    caches.match(req).then(function (hit) {
      return hit || fetch(req).then(function (res) { return keep(req, res); });
    })
  );
});

/* ------------------------------------------------------------ rappels
 * L'application range ici les échéances à venir (titre, date, jours de
 * rappel). À chaque vérification, on prévient pour le seuil franchi le plus
 * proche, une seule fois par seuil.
 */
function notes(mode, run) {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open("lapse-notify", 1);
    req.onupgradeneeded = function () { req.result.createObjectStore("kv"); };
    req.onerror = function () { reject(req.error); };
    req.onsuccess = function () {
      var tx = req.result.transaction("kv", mode);
      var r = run(tx.objectStore("kv"));
      tx.oncomplete = function () { resolve(r && r.result); };
      tx.onerror = function () { reject(tx.error); };
    };
  });
}

function daysTo(iso) {
  var p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!p) return null;
  var now = new Date();
  var a = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.UTC(+p[1], +p[2] - 1, +p[3]) - a) / 86400000);
}

function say(title, body, tag) {
  return self.registration.showNotification(title, {
    body: body, tag: tag, icon: "icon-192.png", badge: "icon-192.png", data: { url: "./" }
  });
}
function tell(e, d) {
  var p = String(e.due).split("-");
  var when = d === null || d < 0 ? "le " + p[2] + "/" + p[1] : d === 0 ? "aujourd'hui" : d === 1 ? "demain" : "dans " + d + " jours";
  return say(e.title, e.what + " " + when, "lapse-" + e.id);
}

function check() {
  return Promise.all([
    notes("readonly", function (st) { return st.get("schedule"); }),
    notes("readonly", function (st) { return st.get("sent"); })
  ]).then(function (r) {
    var list = r[0] || [], sent = r[1] || {}, out = [];
    list.forEach(function (e) {
      var d = daysTo(e.due);
      if (d === null || d < 0) return;
      var steps = (e.leads || []).concat([0]).filter(function (t) { return t >= d; }).sort(function (a, b) { return a - b; });
      if (!steps.length) return;
      var key = e.id + "|" + e.due + "|" + steps[0];
      if (sent[key]) return;
      steps.forEach(function (t) { sent[e.id + "|" + e.due + "|" + t] = 1; });
      out.push({ e: e, d: d });
    });
    // On oublie ce qui concerne des échéances passées depuis longtemps.
    Object.keys(sent).forEach(function (k) {
      var due = k.split("|")[1];
      var d = daysTo(due);
      if (d !== null && d < -60) delete sent[k];
    });
    return notes("readwrite", function (st) { st.put(sent, "sent"); }).then(function () {
      return Promise.all(out.slice(0, 6).map(function (x) {
        return tell(x.e, x.d);
      }));
    });
  }).catch(function () { /* rien à prévenir */ });
}

/* Un rappel arrive du serveur, app fermée. Son texte a été chiffré par un de
 * tes appareils ; la clé est ici, le serveur ne l'a pas. Il faut toujours
 * afficher quelque chose : sinon le téléphone retire l'autorisation. */
function bytes(b) {
  var s = atob(b), a = new Uint8Array(s.length);
  for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
}
function arrive(text) {
  return notes("readonly", function (st) { return st.get("inbox"); }).then(function (k) {
    var p = text.split(".");
    return crypto.subtle.importKey("raw", bytes(k), "AES-GCM", false, ["decrypt"]).then(function (key) {
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(p[0]) }, key, bytes(p[1]));
    });
  }).then(function (buf) {
    var box = JSON.parse(new TextDecoder().decode(buf)), list = box.list;
    if (box.say) return say(box.title || "Lapse", box.say, "lapse-bienvenue");
    if (!list.length) throw new Error("vide");
    return Promise.all(list.map(function (e) { return tell(e, daysTo(e.due)); })).then(function () {
      var more = box.n - list.length;
      return more > 0 ? say("Lapse", more > 1 ? "Et " + more + " autres échéances aujourd'hui" : "Et une autre échéance aujourd'hui", "lapse-plus") : null;
    }).then(function () {
      // Déjà dit : l'app ne le répétera pas à l'ouverture.
      return notes("readonly", function (st) { return st.get("sent"); }).then(function (sent) {
        sent = sent || {};
        list.forEach(function (e) { sent[e.id + "|" + e.due + "|" + e.step] = 1; });
        return notes("readwrite", function (st) { st.put(sent, "sent"); });
      }).catch(function () { /* au pire, un rappel en double */ });
    });
  }).catch(function () {
    return say("Lapse", "Une échéance approche. Ouvre l'app pour la voir.", "lapse-rappel");
  });
}
/* Un partage attend. Ce message-là n'est pas chiffré : il ne dit rien d'autre,
 * et son texte est toujours celui-ci. */
var SHARE = "lapse-partage";
function asked() {
  return self.registration.showNotification("Lapse", {
    body: "Quelqu'un veut partager un document avec toi. Ouvre Lapse pour accepter ou refuser.",
    tag: SHARE, renotify: true, icon: "icon-192.png", badge: "icon-192.png", data: { url: "./", open: SHARE }
  });
}
self.addEventListener("push", function (e) {
  var text = e.data ? e.data.text() : "";
  e.waitUntil(text === SHARE ? asked() : arrive(text));
});

self.addEventListener("message", function (e) {
  if (e.data && e.data.type === "lapse-check") e.waitUntil ? e.waitUntil(check()) : check();
});
self.addEventListener("periodicsync", function (e) {
  if (e.tag === "lapse-check") e.waitUntil(check());
});
self.addEventListener("notificationclick", function (e) {
  var share = !!e.notification.data && e.notification.data.open === SHARE;
  e.notification.close();
  // Noté ici, lu par l'app une fois déverrouillée : rien ne se perd si elle se recharge.
  e.waitUntil(
    (share ? notes("readwrite", function (st) { st.put(Date.now(), "ouvrir"); }).catch(function () {}) : Promise.resolve()).then(function () {
      return self.clients.matchAll({ type: "window", includeUncontrolled: true });
    }).then(function (list) {
      for (var i = 0; i < list.length; i++) if ("focus" in list[i]) {
        if (share) list[i].postMessage({ type: SHARE });
        return list[i].focus();
      }
      return self.clients.openWindow ? self.clients.openWindow("./") : null;
    })
  );
});
