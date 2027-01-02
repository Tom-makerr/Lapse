/* Lapse — compte en ligne
 *
 * Remplace le compte « sur cet appareil » de runtime-local.js par un vrai
 * compte : une adresse e-mail et un mot de passe, et des fiches qui suivent
 * d'un appareil à l'autre. Firebase garde les comptes et les fiches.
 *
 * L'application ne voit pas la différence : même interface, window.claude.use.
 *
 * Les fiches et les photos partent chiffrées. La clé qui les ouvre est rangée
 * à côté, enfermée deux fois : par le mot de passe et par la réponse à la
 * question secrète. Le serveur ne reçoit jamais la clé en clair.
 *
 *   users/{uid}                 prénom et nom chiffrés, clés enfermées
 *   users/{uid}/docs/{chemin}   une fiche ou les réglages, chiffrés
 *   users/{uid}/files/{id}      une pièce jointe : type, taille, morceaux
 *   users/{uid}/parts/{id}-{n}  ses morceaux chiffrés (1 Mo au plus par document)
 *   annuaire, partages          le partage avec un autre compte (voir plus bas)
 *
 * Sans compte-config.js, ce fichier ne fait rien et l'ancien mode reste.
 */
(function () {
  "use strict";

  var C = window.LAPSE_CLOUD, K = window.__lapseKit;
  if (!C || !K || !K.subtle) return;

  var subtle = K.subtle, el = K.el, champ = K.champ;
  var TURNS = 600000;                    // tours de PBKDF2 pour les boîtes en ligne
  var PART = 900000;                     // octets par morceau de pièce jointe
  var MAX_FILE = 10 * 1048576;
  var DEV_KEY = "lapse-online-v1";       // par compte : nom, verrou, clés enfermées
  var KEEP = "lapse-online-key-v1";      // la clé, quand l'app n'est pas verrouillée
  var TAB = "lapse-online-tab-v1";       // la clé, le temps de l'onglet
  var FILE_DB = "lapse-files-online";
  var ARCHIVE_DAYS = 30;

  var auth = null, fs = null, me = null, acc = null, key = null;
  var data = {}, lastIv = {}, busy = {}, chains = {}, watchers = [];
  var metas = {}, syncing = { pending: false, error: "" }, syncWatch = [];

  function fail(code) { return new Error(code); }
  function nothing() { return null; }

  /* ------------------------------------------------------------ démarrage */

  function script(src) {
    return new Promise(function (ok, no) {
      var s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = function () { no(fail("réseau")); };
      document.head.appendChild(s);
    });
  }

  var booted = null;
  function boot() {
    return booted || (booted = script("lib/firebase-app-compat.js").then(function () {
      return Promise.all([script("lib/firebase-auth-compat.js"), script("lib/firebase-firestore-compat.js")]);
    }).then(function () {
      var fb = window.firebase;
      fb.initializeApp(C.config);
      auth = fb.auth(); fs = fb.firestore();
      auth.languageCode = "fr";
      if (C.emulator) {
        auth.useEmulator("http://" + C.emulator + ":9099", { disableWarnings: true });
        fs.useEmulator(C.emulator, C.port || 8080);
      }
      // Les fiches restent lisibles et modifiables sans réseau ; ce qui a
      // changé part au retour de la connexion.
      return fs.enablePersistence({ synchronizeTabs: true }).catch(nothing);
    }).then(function () {
      return new Promise(function (ok) {
        var stop = auth.onAuthStateChanged(function (u) { stop(); me = u; ok(u); });
      });
    }));
  }

  /* --------------------------------------------------- le compte, ici aussi */

  function device() { return K.readJSON(DEV_KEY, {}); }
  function saveDevice(a) { var all = device(); all[a.id] = a; K.writeJSON(DEV_KEY, all); }
  function forgetKeys() {
    try {
      window.localStorage.removeItem(KEEP);
      window.sessionStorage.removeItem(TAB);
    } catch (e) { /* ignore */ }
  }
  function rememberKey(k) {
    key = k;
    return subtle.exportKey("raw", k).then(function (raw) {
      var v = JSON.stringify({ id: acc.id, k: K.b64(raw) });
      try { window.sessionStorage.setItem(TAB, v); } catch (e) { /* ignore */ }
      try {
        // Face ID sans PRF ne fait que barrer l'entrée : la clé reste là.
        var open = K.lockOf(acc) === "none" || (K.lockOf(acc) === "device" && !acc.lock.wrap);
        if (open) window.localStorage.setItem(KEEP, v); else window.localStorage.removeItem(KEEP);
      } catch (e) { /* ignore */ }
    }).catch(nothing);
  }
  function readKey(store, name) {
    var v = null;
    try { v = JSON.parse(store.getItem(name)); } catch (e) { v = null; }
    if (!v || !me || v.id !== me.uid) return Promise.resolve(null);
    return K.importRaw(K.unb64(v.k)).catch(nothing);
  }

  function box(secret, k) {
    var salt = K.newSalt();
    return K.kek(secret, salt, TURNS).then(function (l) { return K.enclose(l, k); })
      .then(function (b) { return { salt: salt, iv: b.iv, data: b.data, n: TURNS }; });
  }
  function unbox(secret, b) {
    return K.kek(secret, b.salt, b.n).then(function (l) { return K.disclose(l, b); });
  }
  function answerKey(a) { return "lapse-q:" + K.normAnswer(a); }

  // « next » n'existe que si un changement de mot de passe a été coupé en route.
  function openWith(password) {
    var w = acc.wrap || {};
    if (!w.pass) return Promise.reject(fail("mot de passe"));
    return unbox(password, w.pass).catch(function () {
      if (!w.next) throw fail("mot de passe");
      return unbox(password, w.next).catch(function () { throw fail("mot de passe"); });
    });
  }

  function seal(value, k) {
    var iv = window.crypto.getRandomValues(new Uint8Array(12));
    return subtle.encrypt({ name: "AES-GCM", iv: iv }, k || key, new TextEncoder().encode(JSON.stringify(value)))
      .then(function (buf) { return { e: K.b64(buf), iv: K.b64(iv) }; });
  }
  function unseal(b, k) {
    return subtle.decrypt({ name: "AES-GCM", iv: K.unb64(b.iv) }, k || key, K.unb64(b.e))
      .then(function (buf) { return JSON.parse(new TextDecoder().decode(buf)); });
  }

  function home() { return fs.collection("users").doc(me.uid); }
  function stamp() { return window.firebase.firestore.FieldValue.serverTimestamp(); }

  /* Le profil : créé à l'inscription, ou plus tard si elle a été coupée. */
  function createProfile(first, last, question, answer, password) {
    var k = null, wrap = {};
    acc = { id: me.uid, first: first, last: last, email: me.email || "" };
    return K.newDataKey().then(function (x) {
      k = x;
      return Promise.all([box(password, k), box(answerKey(answer), k), seal({ first: first, last: last }, k)]);
    }).then(function (r) {
      wrap.pass = r[0]; wrap.sq = r[1]; wrap.sq.q = String(question).trim().slice(0, 120);
      return home().set({ v: 1, me: r[2], wrap: wrap, at: stamp() });
    }).then(function () {
      acc.wrap = wrap;
      saveDevice(acc);
      return rememberKey(k);
    }).then(function () { return acc; });
  }

  // Le profil en ligne fait foi ; le verrou (Face ID) reste propre à l'appareil.
  function fetchProfile() {
    return home().get({ source: "server" }).then(function (snap) {
      if (!snap.exists) return null;
      var d = snap.data(), old = device()[me.uid] || {};
      acc = { id: me.uid, first: old.first || "", last: old.last || "", email: me.email || "", wrap: d.wrap || {}, box: d.me };
      if (old.lock) acc.lock = old.lock;
      return acc;
    });
  }
  function openProfile(k) {
    var named = acc.box ? unseal(acc.box, k).then(function (n) { acc.first = n.first; acc.last = n.last; }) : Promise.resolve();
    return named.then(function () { delete acc.box; saveDevice(acc); return rememberKey(k); }).then(function () { return acc; });
  }

  function rewrap(password, k) {
    return box(password, k).then(function (b) {
      return home().update({ "wrap.pass": b, "wrap.next": window.firebase.firestore.FieldValue.delete() }).then(function () {
        acc.wrap.pass = b; delete acc.wrap.next;
        saveDevice(acc);
      });
    });
  }

  /* ------------------------------------------------------------ documents */

  function fire() { watchers.slice().forEach(function (w) { w(); }); }
  function prefix() { return "data/users/" + me.uid + "/"; }
  function toId(path) { return path.slice(prefix().length).replace(/\//g, "~"); }
  function toPath(id) { return prefix() + id.replace(/~/g, "/"); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function setSync(pending, error) {
    if (error !== undefined) syncing.error = error;
    if (pending !== null) syncing.pending = pending;
    syncWatch.forEach(function (w) { w(syncing); });
  }
  function refused(e) {
    setSync(null, e && e.code === "resource-exhausted" ? "plein" : "refus");
  }

  // Un document à la fois, dans l'ordre : une suppression ne peut pas être
  // rattrapée par un enregistrement parti avant elle.
  function chain(path, job) {
    busy[path] = (busy[path] || 0) + 1;
    chains[path] = (chains[path] || Promise.resolve()).then(job).catch(refused).then(function () {
      busy[path] -= 1;
      if (!busy[path]) { delete busy[path]; delete chains[path]; }
    });
    return chains[path];
  }
  function write(path) {
    var value = data[path];
    return chain(path, function () {
      return seal(value).then(function (b) {
        lastIv[path] = b.iv;
        // La promesse de Firestore attend le serveur : on ne l'attend pas.
        home().collection("docs").doc(toId(path)).set({ e: b.e, iv: b.iv, at: stamp() }).then(acked, refused);
      });
    });
  }
  function erase(path) {
    return chain(path, function () {
      delete lastIv[path];
      home().collection("docs").doc(toId(path)).delete().catch(refused);
      return Promise.resolve();
    });
  }

  function snapshotOf(path) {
    var there = Object.prototype.hasOwnProperty.call(data, path);
    return {
      id: path.slice(path.lastIndexOf("/") + 1), exists: there,
      data: function () { return there ? data[path] : undefined; },
      metadata: { fromCache: false, hasPendingWrites: false }
    };
  }
  function listOf(path) {
    var pre = path + "/";
    var docs = Object.keys(data).filter(function (p) {
      return p.indexOf(pre) === 0 && p.slice(pre.length).indexOf("/") === -1;
    }).sort().map(snapshotOf);
    return { docs: docs, size: docs.length, empty: !docs.length, docChanges: function () { return []; },
             metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function subscribe(w) {
    watchers.push(w);
    window.setTimeout(w, 0);
    return function () { watchers = watchers.filter(function (x) { return x !== w; }); };
  }
  function newId(c) { return c + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  function docRef(path) {
    return {
      id: path.slice(path.lastIndexOf("/") + 1), path: path,
      get: function () { return Promise.resolve(snapshotOf(path)); },
      set: function (v) { data[path] = clone(v); write(path); fire(); return Promise.resolve(); },
      update: function (f) {
        var v = clone(data[path] || {});
        Object.keys(f).forEach(function (k) { v[k] = f[k]; });
        data[path] = clone(v); write(path); fire();
        return Promise.resolve();
      },
      delete: function () { delete data[path]; erase(path); fire(); return Promise.resolve(); },
      onSnapshot: function (next) { return subscribe(function () { next(snapshotOf(path)); }); },
      collection: function (n) { return colRef(path + "/" + n); }
    };
  }
  function colRef(path) {
    return {
      path: path,
      doc: function (id) { return docRef(path + "/" + (id || newId("l"))); },
      add: function (v) { var r = docRef(path + "/" + newId("l")); return r.set(v).then(function () { return r; }); },
      get: function () { return Promise.resolve(listOf(path)); },
      onSnapshot: function (next) { return subscribe(function () { next(listOf(path)); }); }
    };
  }

  /* Ce qui arrive du serveur, ou de la copie gardée ici quand il n'y a pas de
     réseau. Nos propres écritures reviennent aussi : elles sont déjà là. */
  function apply(changes) {
    var touched = false;
    return Promise.all(changes.map(function (c) {
      var path = toPath(c.doc.id), d = c.doc.data();
      if (busy[path]) return null;
      if (c.type === "removed") {
        if (path in data) { delete data[path]; delete lastIv[path]; touched = true; }
        return null;
      }
      if (d.iv === lastIv[path]) return null;
      return unseal(d).then(function (v) {
        if (busy[path]) return;
        data[path] = v; lastIv[path] = d.iv; touched = true;
      }).catch(nothing);               // illisible : on ne l'écrase pas, on l'ignore
    })).then(function () { if (touched) fire(); });
  }

  function listen() {
    var queue = Promise.resolve();
    var docs = new Promise(function (ok, no) {
      home().collection("docs").onSnapshot({ includeMetadataChanges: true }, function (snap) {
        var ch = snap.docChanges();
        setSync(snap.metadata.hasPendingWrites);
        queue = queue.then(function () { return apply(ch); }).then(ok);
      }, no);
    });
    var files = new Promise(function (ok, no) {
      home().collection("files").onSnapshot(function (snap) {
        snap.docChanges().forEach(function (c) {
          if (c.type === "removed") { delete metas[c.doc.id]; dropLocal(c.doc.id); }
          else metas[c.doc.id] = c.doc.data();
        });
        ok();
        fetchMissing();
      }, no);
    });
    // Déconnecté ailleurs (mot de passe changé, compte supprimé) : on repart
    // de l'écran de connexion au lieu de laisser croire que tout s'enregistre.
    auth.onAuthStateChanged(function (u) {
      if (!u && !leaving) { leaving = true; forgetKeys(); savePush(bare(false)); quiet().then(function () { window.location.reload(); }); }
    });
    return Promise.all([docs, files]);
  }
  // Après des échecs, Firestore espace ses essais (jusqu'à une minute) : on le
  // relance avant un transfert. Le retour du réseau, il le gère lui-même.
  function wake() {
    return fs.disableNetwork().then(function () { return fs.enableNetwork(); }).catch(nothing);
  }
  var lastAck = 0;
  function acked() { lastAck = Date.now(); }
  /* Attend que tout soit écrit. Si rien n'aboutit pendant 30 secondes (réseau
     changé en route, connexion morte), on relance au lieu d'attendre pour rien. */
  // `calm` : sans relancer d'emblée, quand la connexion marche.
  function settle(calm) {
    acked();
    var t = window.setInterval(function () {
      if (Date.now() - lastAck > 30000) { acked(); wake(); }
    }, 5000);
    function stop() { window.clearInterval(t); }
    var p = (calm ? Promise.resolve() : wake()).then(function () { return fs.waitForPendingWrites(); });
    p.then(stop, stop);
    return p;
  }
  // Juste après une coupure, la lecture peut encore échouer un instant.
  function reread(ref, tries) {
    return ref.get({ source: "server" }).catch(function (e) {
      if (tries <= 0 || (e && e.code !== "unavailable")) throw e;
      return new Promise(function (ok) { window.setTimeout(ok, 2000); }).then(function () { return reread(ref, tries - 1); });
    });
  }

  /* -------------------------------------------------------- pièces jointes */

  window.__lapseBlobs = window.__lapseBlobs || {};
  var local = {};        // identifiants déjà gardés sur cet appareil
  var fetching = null;

  function withFiles(mode, run) {
    return new Promise(function (ok, no) {
      if (!window.indexedDB) { no(fail("indexeddb")); return; }
      var req = window.indexedDB.open(FILE_DB, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("blobs"); };
      req.onerror = function () { no(req.error); };
      req.onsuccess = function () {
        var tx = req.result.transaction("blobs", mode), r = run(tx.objectStore("blobs"));
        tx.oncomplete = function () { req.result.close(); ok(r ? r.result : undefined); };
        tx.onerror = tx.onabort = function () { req.result.close(); no(tx.error); };
      };
    });
  }
  function sealBytes(buf, given) {
    var iv = given || window.crypto.getRandomValues(new Uint8Array(12));
    return subtle.encrypt({ name: "AES-GCM", iv: iv }, key, buf).then(function (enc) { return { enc: enc, iv: iv }; });
  }
  function show(id, rec) {
    return subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, key, rec.enc).then(function (buf) {
      var url = URL.createObjectURL(new Blob([buf], { type: rec.type }));
      window.__lapseBlobs[id] = url; local[id] = 1;
      // Une fiche ouverte avant l'arrivée de sa photo la reçoit sur place.
      [].forEach.call(document.querySelectorAll('img[src="/_blob/' + id + '"]'), function (i) { i.src = url; });
      [].forEach.call(document.querySelectorAll('a[href="/_blob/' + id + '"]'), function (a) { a.href = url; });
    });
  }
  function dropLocal(id) {
    if (window.__lapseBlobs[id]) { URL.revokeObjectURL(window.__lapseBlobs[id]); delete window.__lapseBlobs[id]; }
    delete local[id];
    return withFiles("readwrite", function (s) { s.delete(me.uid + "/" + id); }).catch(nothing);
  }
  function primeFiles() {
    var recs = [], pre = me.uid + "/";
    return withFiles("readonly", function (s) {
      var r = s.openCursor(IDBKeyRange.bound(pre, pre + "\uffff"));
      r.onsuccess = function () {
        var c = r.result;
        if (c) { recs.push([String(c.key).slice(pre.length), c.value]); c.continue(); }
      };
    }).catch(nothing).then(function () {
      return Promise.all(recs.map(function (x) { return show(x[0], x[1]).catch(nothing); }));
    });
  }

  // Les pièces jointes ajoutées sur un autre appareil, une par une.
  function fetchMissing() {
    if (fetching || !key) return fetching;
    var todo = Object.keys(metas).filter(function (id) { return !local[id]; });
    if (!todo.length) return null;
    fetching = todo.reduce(function (p, id) {
      return p.then(function () { return fetchOne(id).catch(nothing); });
    }, Promise.resolve()).then(function () { fetching = null; fire(); });
    return fetching;
  }
  function fetchOne(id) {
    var m = metas[id], jobs = [];
    if (!m || local[id]) return Promise.resolve();
    for (var i = 0; i < m.n; i++) jobs.push(home().collection("parts").doc(id + "-" + i).get());
    return Promise.all(jobs).then(function (parts) {
      var all = parts.map(function (p) { if (!p.exists) throw fail("incomplet"); return p.data().d.toUint8Array(); });
      var size = all.reduce(function (n, a) { return n + a.length; }, 0), out = new Uint8Array(size), at = 0;
      all.forEach(function (a) { out.set(a, at); at += a.length; });
      var rec = { enc: out.buffer, iv: K.unb64(m.iv), type: m.type };
      return show(id, rec).then(function () {
        return withFiles("readwrite", function (s) { s.put(rec, me.uid + "/" + id); }).catch(nothing);
      });
    });
  }

  /* Une photo de téléphone pèse plusieurs Mo : réduite, un ticket reste net et
     tient dans l'espace gratuit. Une petite image ou un PDF part tel quel. */
  function lighten(blob) {
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(blob.type) || blob.size < 350000) return Promise.resolve(blob);
    return new Promise(function (ok) {
      var url = URL.createObjectURL(blob), img = new Image();
      var end = function (b) { URL.revokeObjectURL(url); ok(b && b.size < blob.size ? b : blob); };
      img.onerror = function () { end(null); };
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        var k = Math.min(1, 1200 / Math.min(w, h), 4000 / Math.max(w, h));
        var cv = document.createElement("canvas");
        cv.width = Math.round(w * k); cv.height = Math.round(h * k);
        var cx = cv.getContext("2d");
        cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height);
        cx.drawImage(img, 0, 0, cv.width, cv.height);
        cv.toBlob(end, "image/jpeg", 0.74);
      };
      img.src = url;
    });
  }

  function putFile(id, blob, iv) {
    if (blob.size > MAX_FILE) return Promise.reject({ code: "too_large", message: "Fichier trop lourd" });
    return blob.arrayBuffer().then(function (buf) { return sealBytes(buf, iv); }).then(function (box2) {
      var rec = { enc: box2.enc, iv: box2.iv, type: blob.type || "application/octet-stream" };
      return withFiles("readwrite", function (s) { s.put(rec, me.uid + "/" + id); }).catch(nothing).then(function () {
        local[id] = 1;
        window.__lapseBlobs[id] = URL.createObjectURL(blob);
        var bytes = new Uint8Array(rec.enc), n = Math.ceil(bytes.length / PART), Bytes = window.firebase.firestore.Blob;
        for (var i = 0; i < n; i++) {
          home().collection("parts").doc(id + "-" + i)
            .set({ d: Bytes.fromUint8Array(bytes.slice(i * PART, (i + 1) * PART)) }).then(acked, refused);
        }
        // La fiche de la pièce en dernier : qui la voit trouve tous ses morceaux.
        metas[id] = { iv: K.b64(rec.iv), type: rec.type, size: bytes.length, n: n };
        home().collection("files").doc(id).set({ iv: metas[id].iv, type: rec.type, size: bytes.length, n: n, at: stamp() }).then(acked, refused);
      });
    });
  }

  var files = {
    upload: function (blob) {
      var id = newId("f");
      return lighten(blob).then(function (b) {
        return putFile(id, b).then(function () {
          return { id: id, url: window.__lapseBlobs[id], sizeBytes: b.size, contentType: b.type || "application/octet-stream" };
        });
      });
    },
    list: function () {
      var ids = Object.keys(metas);
      return Promise.resolve({
        assets: ids.map(function (id) { return { id: id, url: window.__lapseBlobs[id] || "" }; }),
        usage: { files: ids.length, bytes: ids.reduce(function (n, id) { return n + (metas[id].size || 0); }, 0), maxFiles: 0, maxBytes: 0 }
      });
    },
    delete: function (id) {
      var m = metas[id];
      delete metas[id];
      if (m) {
        home().collection("files").doc(id).delete().catch(refused);
        for (var i = 0; i < m.n; i++) home().collection("parts").doc(id + "-" + i).delete().catch(refused);
      }
      return dropLocal(id).then(function () { return { deleted: true }; });
    }
  };

  /* ------------------------------------- les fiches déjà sur cet appareil
     Avant le compte en ligne, tout vivait ici. On rouvre ces comptes, on
     envoie leurs fiches, on relit ce que le serveur a reçu, et seulement
     alors on les note comme transférés. La copie d'origine reste encore
     trente jours, chiffrée. */

  function mineIn(raw, id) {
    return Object.keys(raw).filter(function (p) { return p.indexOf("data/users/" + id + "/") === 0; });
  }
  function countOld(a, raw) {
    return mineIn(raw || K.rawStore(), a.id).filter(function (p) { return p.indexOf("/profile/items/") > 0; }).length;
  }
  // `all` : aussi ceux dont on a dit « Commencer sans », pour les Réglages.
  function oldAccounts(all) {
    var list = K.accounts(), raw = K.rawStore();
    return Object.keys(list).map(function (id) { return list[id]; }).filter(function (a) {
      return !a.moved && (all || !a.kept) && countOld(a, raw) > 0;
    });
  }
  function fiches(n) { return n > 1 ? n + " fiches" : "une fiche"; }
  function openOld(a, password) {
    return K.hash(password, a.salt).then(function (h) {
      if (h !== a.hash || (!a.keySalt && !(a.wrap && a.wrap.pass))) throw fail("mot de passe");
      return K.keyFromPassword(a, password);
    });
  }
  function oldValue(b, k) {
    if (b && b.__enc) {
      return subtle.decrypt({ name: "AES-GCM", iv: K.unb64(b.iv) }, k, K.unb64(b.__enc))
        .then(function (buf) { return JSON.parse(new TextDecoder().decode(buf)); });
    }
    return Promise.resolve(b && b.__plain !== undefined ? b.__plain : b);
  }

  function move(a, k) {
    var raw = K.rawStore(), pre = "data/users/" + a.id + "/", paths = mineIn(raw, a.id), sent = [], pics = [], lost = 0;
    return Promise.all(paths.map(function (p) {
      return oldValue(raw[p], k).then(function (v) { return [prefix() + p.slice(pre.length), v]; }, function () { lost += 1; return null; });
    })).then(function (list) {
      list.filter(Boolean).forEach(function (x) {
        if (x[0] in data) return;                       // déjà envoyé, ou réglage déjà en ligne
        data[x[0]] = x[1]; write(x[0]);
      });
      sent = list.filter(Boolean).map(function (x) { return x[0]; });
      var text = JSON.stringify(list), keys = [], recs = [];
      return K.withFiles("readonly", function (s) {
        var r = s.openCursor();
        r.onsuccess = function () { var c = r.result; if (c) { keys.push(c.key); recs.push(c.value); c.continue(); } };
      }).catch(nothing).then(function () {
        // Seulement les pièces jointes citées par ces fiches.
        return keys.reduce(function (p, id, i) {
          return p.then(function () {
            if (text.indexOf('"' + id + '"') === -1) return null;
            if (metas[id]) { pics.push(id); return null; }       // déjà envoyée par un essai précédent
            var rec = recs[i];
            var plain = rec instanceof Blob ? Promise.resolve(rec)
              : subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, k, rec.enc).then(function (b) { return new Blob([b], { type: rec.type }); });
            return plain.then(lighten).then(function (b) { return putFile(id, b); }).then(function () { pics.push(id); });
          }).catch(function () { lost += 1; });
        }, Promise.resolve());
      });
    }).then(function () {
      return Promise.all(Object.keys(chains).map(function (p) { return chains[p]; }));
    }).then(function () {
      return settle();
    }).then(function () {
      return Promise.all([reread(home().collection("docs"), 10), reread(home().collection("files"), 10)]);
    }).then(function (r) {
      var there = {}, shots = {};
      r[0].forEach(function (d) { there[toPath(d.id)] = d.data(); });
      r[1].forEach(function (d) { shots[d.id] = 1; });
      if (sent.some(function (p) { return !there[p]; }) || pics.some(function (id) { return !shots[id]; })) throw fail("incomplet");
      // On rouvre vraiment ce que le serveur renvoie, pas seulement son nom.
      return Promise.all(sent.map(function (p) { return unseal(there[p]); }));
    }).then(function () {
      var fresh = K.accounts()[a.id] || a;
      fresh.moved = { to: me.uid, at: new Date().toISOString(), lost: lost };
      K.saveAccount(fresh);
      try {
        if (window.localStorage.getItem(K.keys.session) === a.id) {
          [K.keys.session, K.keys.key].forEach(function (n) { window.localStorage.removeItem(n); });
          window.sessionStorage.removeItem(K.keys.tab);
        }
      } catch (e) { /* ignore */ }
      fire();
      return { items: sent.filter(function (p) { return p.indexOf("/profile/items/") > 0; }).length, files: pics.length, lost: lost };
    });
  }

  // La copie d'origine s'efface trente jours après un transfert vérifié.
  function sweep() {
    var all = K.accounts(), raw = K.rawStore(), gone = [];
    Object.keys(all).forEach(function (id) {
      var m = all[id].moved;
      if (m && m.to === me.uid && !m.lost && Date.now() - new Date(m.at).getTime() > ARCHIVE_DAYS * 86400000) gone.push(id);
    });
    if (!gone.length) return;
    gone.forEach(function (id) { mineIn(raw, id).forEach(function (p) { delete raw[p]; }); delete all[id]; });
    K.writeJSON(K.keys.store, raw);
    K.writeJSON(K.keys.accounts, all);
    if (!Object.keys(all).length) K.withFiles("readwrite", function (s) { s.clear(); }).catch(nothing);
  }

  /* ---------------------------------------------------------------- écrans */

  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function saying(e) {
    var c = (e && e.code) || (e && e.message) || "";
    if (/network|unavailable|réseau/.test(c)) return "Pas de connexion internet : réessaie dans un instant";
    if (/too-many/.test(c)) return "Trop d'essais : réessaie dans quelques minutes";
    if (/email-already/.test(c)) return "Un compte existe déjà avec cette adresse : connecte-toi";
    if (/invalid-email/.test(c)) return "Cette adresse e-mail n'est pas valide";
    if (/weak-password|password-does-not/.test(c)) return "Choisis un mot de passe plus long";
    if (/credential|wrong-password|user-not-found|mot de passe/i.test(c)) return "E-mail ou mot de passe incorrect";
    if (/user-disabled/.test(c)) return "Ce compte est désactivé";
    return "Ça n'a pas abouti : réessaie dans un instant";
  }

  function screens(first, arg) {
    K.authStyles();
    return new Promise(function (resolve) {
      var host = el("div"); host.id = "lapseAuth";
      document.body.appendChild(host);
      function done(v) { host.remove(); resolve(v); }

      function page(title, lead) {
        host.textContent = "";
        var b = el("form", "box"); b.noValidate = true;
        b.innerHTML = K.MARK;
        b.appendChild(el("h1", "", title));
        if (lead) b.appendChild(el("p", "lead", lead));
        host.appendChild(b);
        host.scrollTop = 0;
        return b;
      }
      function field(b, name, type, auto, value) {
        var c = champ(name, type, auto);
        if (value) c.input.value = value;
        if (type === "email") { c.input.autocapitalize = "off"; c.input.spellcheck = false; c.input.inputMode = "email"; }
        b.appendChild(c.label);
        return c.input;
      }
      function button(cls, text, run) {
        var x = el("button", cls, text); x.type = "button";
        if (run) x.addEventListener("click", run);
        return x;
      }
      /* Le bouton principal : erreurs au même endroit, touche Entrée, et pas
         de double envoi pendant l'attente. `run` rend une promesse, ou un
         texte quand il manque quelque chose. */
      function submit(b, text, wait, run) {
        var err = el("div", "err"); err.setAttribute("role", "alert");
        var go = button("go", text); go.type = "submit";
        b.appendChild(err); b.appendChild(go);
        b.addEventListener("submit", function (e) {
          e.preventDefault();
          if (go.disabled) return;
          err.textContent = "";
          var r = run();
          if (typeof r === "string") { err.textContent = r; return; }
          go.disabled = true; go.textContent = wait;
          r.catch(function (x) {
            go.disabled = false; go.textContent = text;
            err.textContent = x && x.say ? x.say : saying(x);
          });
        });
        return err;
      }

      function welcome() {
        var old = oldAccounts(), n = old.reduce(function (t, a) { return t + countOld(a); }, 0);
        var b = page(old.length ? "Ton compte passe en ligne" : "Bienvenue dans Lapse", old.length
          ? "Tu as " + fiches(n) + " sur cet appareil. Crée ton compte avec ton e-mail pour " + (n > 1 ? "les" : "la") + " garder et " + (n > 1 ? "les" : "la") + " retrouver partout."
          : "Les dates qui coûtent de l'argent quand on les oublie : garanties, abonnements, péremption, entretien.");
        var p = el("div", "pair");
        var create = button(old.length ? "go" : "alt", "Créer un compte", signUp);
        var login = button(old.length ? "alt" : "go", "Se connecter", function () { signIn(); });
        (old.length ? [create, login] : [login, create]).forEach(function (x) { p.appendChild(x); });
        b.appendChild(p);
      }

      function signIn(mail) {
        var known = device(), ids = Object.keys(known);
        var b = page("Se connecter", "Ton e-mail et ton mot de passe Lapse.");
        var m = field(b, "E-mail", "email", "username", mail || (ids.length === 1 ? known[ids[0]].email : ""));
        var p = field(b, "Mot de passe", "password", "current-password");
        submit(b, "Se connecter", "Connexion…", function () {
          if (!EMAIL.test(m.value.trim())) return "Écris ton adresse e-mail";
          if (!p.value) return "Il manque le mot de passe";
          return auth.signInWithEmailAndPassword(m.value.trim(), p.value).then(function (r) {
            me = r.user;
            return enter(p.value);
          });
        });
        b.appendChild(button("link", "Mot de passe oublié ?", function () { forgot(m.value.trim()); }));
        b.appendChild(button("link", "Retour", welcome));
        (m.value ? p : m).focus();
      }

      // Connecté : reste à ouvrir les fiches avec ce mot de passe.
      function enter(password) {
        return fetchProfile().then(function (a) {
          if (!a) { profile(password); return null; }
          return openWith(password).then(function (k) {
            var tidy = acc.wrap.next ? rewrap(password, k).catch(nothing) : Promise.resolve();
            return tidy.then(function () { return openProfile(k); }).then(done);
          }, function () {
            // Le mot de passe a été remplacé par e-mail. La clé encore gardée
            // sur cet appareil suffit ; sinon, la question secrète.
            return Promise.all([readKey(window.sessionStorage, TAB), readKey(window.localStorage, KEEP)]).then(function (r) {
              var k = r[0] || r[1];
              if (!k) { secret(password); return null; }
              return rewrap(password, k).then(function () { return openProfile(k); }).then(done);
            });
          });
        });
      }

      function identity(b) {
        var old = oldAccounts()[0], pair = el("div", "two");
        b.appendChild(pair);
        var f = champ("Prénom", "text", "given-name"), l = champ("Nom", "text", "family-name");
        if (old) { f.input.value = old.first || ""; l.input.value = old.last || ""; }
        pair.appendChild(f.label); pair.appendChild(l.label);
        return { f: f.input, l: l.input, q: old && old.wrap && old.wrap.sq ? old.wrap.sq.q : "" };
      }
      function question(b, current) {
        var q = K.questionPicker(current);
        b.appendChild(q.wrap);
        var a = champ("Ta réponse", "text", "off");
        a.input.autocapitalize = "off"; a.input.spellcheck = false;
        b.appendChild(a.label);
        return { q: q.value, a: a.input, missing: function () {
          return !q.value() ? "Écris ta question secrète" : K.normAnswer(a.input.value).length < 2 ? "Il manque la réponse à ta question" : "";
        } };
      }

      function signUp() {
        var b = page("Créer un compte", "Tes fiches te suivent sur tous tes appareils.");
        var who = identity(b);
        var m = field(b, "E-mail", "email", "username");
        var p = field(b, "Mot de passe", "password", "new-password");
        var p2 = field(b, "Confirmer", "password", "new-password");
        var s = question(b, who.q);
        submit(b, "Créer mon compte", "Création…", function () {
          if (!who.f.value.trim() || !who.l.value.trim()) return "Il manque le prénom ou le nom";
          if (!EMAIL.test(m.value.trim())) return "Écris une adresse e-mail valide";
          if (p.value.length < 8) return "Le mot de passe doit faire au moins 8 caractères";
          if (p.value !== p2.value) return "Les deux mots de passe ne correspondent pas";
          if (s.missing()) return s.missing();
          return auth.createUserWithEmailAndPassword(m.value.trim(), p.value).then(function (r) {
            me = r.user;
            me.sendEmailVerification().catch(nothing);
            return createProfile(who.f.value.trim(), who.l.value.trim(), s.q(), s.a.value, p.value);
          }).then(done);
        });
        b.appendChild(button("link", "Retour", welcome));
        b.appendChild(el("p", "fine", "Tes fiches et tes photos sont chiffrées avant de partir en ligne. Si tu oublies ton mot de passe, " +
          "un e-mail te permet d'en choisir un nouveau, puis ta réponse secrète rouvre tes fiches : garde une réponse que tu n'oublieras pas."));
        (who.f.value ? m : who.f).focus();
      }

      // Inscription coupée en route : le compte existe, pas encore son profil.
      function profile(password) {
        var b = page("Encore une étape", "Ton compte est créé. Il manque ton nom et ta question secrète.");
        var who = identity(b), s = question(b, who.q);
        submit(b, "Terminer", "Un instant…", function () {
          if (!who.f.value.trim() || !who.l.value.trim()) return "Il manque le prénom ou le nom";
          if (s.missing()) return s.missing();
          return createProfile(who.f.value.trim(), who.l.value.trim(), s.q(), s.a.value, password).then(done);
        });
      }

      function forgot(mail) {
        var b = page("Mot de passe oublié", "On t'envoie un e-mail pour en choisir un nouveau.");
        var m = field(b, "E-mail", "email", "username", mail);
        submit(b, "Envoyer l'e-mail", "Envoi…", function () {
          var v = m.value.trim();
          if (!EMAIL.test(v)) return "Écris ton adresse e-mail";
          return auth.sendPasswordResetEmail(v).catch(function (e) {
            // On ne dit pas si l'adresse a un compte ou non.
            if (e.code !== "auth/user-not-found") throw e;
          }).then(function () {
            var c = page("Regarde tes e-mails", "Si un compte existe pour " + v + ", un lien vient de partir. Choisis ton nouveau mot de passe, puis reviens te connecter ici. Pense à vérifier les indésirables.");
            c.appendChild(button("go", "Se connecter", function () { signIn(v); }));
          });
        });
        b.appendChild(button("link", "Retour", function () { signIn(m.value.trim()); }));
        m.focus();
      }

      function secret(password) {
        var b = page("Une dernière vérification", "Ton mot de passe a changé. Réponds à ta question secrète pour rouvrir tes fiches.");
        b.appendChild(el("div", "ask", acc.wrap.sq.q));
        var a = field(b, "Ta réponse", "text", "off");
        a.autocapitalize = "off"; a.spellcheck = false;
        submit(b, "Rouvrir mes fiches", "Un instant…", function () {
          if (!K.normAnswer(a.value)) return "Il manque ta réponse";
          return unbox(answerKey(a.value), acc.wrap.sq).catch(function () {
            a.select();
            throw { say: "Ce n'est pas la bonne réponse" };
          }).then(function (k) {
            return rewrap(password, k).then(function () { return openProfile(k); }).then(done);
          });
        });
        b.appendChild(button("link", "J'ai oublié la réponse", function () { startOver(password); }));
        a.focus();
      }

      // Sans le mot de passe d'avant ni la réponse, personne ne peut rouvrir
      // les fiches : on peut seulement repartir d'un compte vide.
      function startOver(password) {
        var b = page("Repartir de zéro", "Sans ta réponse, tes fiches en ligne ne peuvent plus être ouvertes, ni par toi ni par Lapse. Tu peux les effacer et garder ton compte. Si tu te souviens de l'ancien mot de passe ou si tu as une sauvegarde, reviens en arrière.");
        b.appendChild(button("go", "Revenir à la question", function () { secret(password); }));
        var sure = false, x = button("link", "Effacer mes fiches et recommencer", function () {
          if (!sure) { sure = true; x.textContent = "Toucher encore pour effacer définitivement"; return; }
          x.disabled = true;
          wipe().then(function () { profile(password); }, function (e) { x.disabled = false; x.textContent = saying(e); sure = false; });
        });
        b.appendChild(x);
      }

      /* Verrouillé : Face ID d'abord quand il est réglé, mot de passe sinon. */
      function unlock() {
        var b = page("Lapse est verrouillé", (acc.first ? acc.first + ", déverrouille" : "Déverrouille") + " pour ouvrir tes fiches.");
        var dev = null;
        if (K.lockOf(acc) === "device") {
          dev = button("link", "Réessayer avec Face ID", tryFace); dev.hidden = true;
          window.setTimeout(function () {
            if (document.visibilityState === "visible") tryFace();
            else document.addEventListener("visibilitychange", function once() {
              if (document.visibilityState !== "visible") return;
              document.removeEventListener("visibilitychange", once);
              tryFace();
            });
          }, 250);
        }
        function tryFace() {
          dev.hidden = true;
          openWithFace().then(rememberKey).then(function () { done(acc); }).catch(function () { dev.hidden = false; });
        }
        var p = field(b, "Mot de passe", "password", "current-password");
        submit(b, "Déverrouiller", "Un instant…", function () {
          if (!p.value) return "Il manque le mot de passe";
          return openWith(p.value).then(rememberKey).then(function () { done(acc); }, function () {
            p.select();
            throw { say: "Mot de passe incorrect" };
          });
        });
        if (dev) b.appendChild(dev);
        b.appendChild(button("link", "Mot de passe oublié ?", function () { leave().then(function () { forgot(acc.email); }); }));
        b.appendChild(button("link", "Changer de compte", function () { leave().then(function () { signIn(" "); }); }));
        if (!dev) p.focus();
      }

      /* Les fiches d'avant, quand leur clé n'est plus là : il faut leur ancien
         mot de passe, une seule fois. */
      function older(list) {
        var a = list[0];
        var b = page("Retrouver tes fiches", "Des fiches de " + (a.first + " " + a.last).trim() + " sont encore rangées sur cet appareil. Entre leur ancien mot de passe pour les ajouter à ton compte en ligne.");
        var p = field(b, "Ancien mot de passe", "password", "off");
        submit(b, "Ajouter ces fiches", "Transfert…", function () {
          if (!p.value) return "Il manque le mot de passe";
          return openOld(a, p.value).catch(function () { throw { say: "Ce n'est pas le bon mot de passe" }; })
            .then(function (k) { return moving(a, k); })
            .then(function () { next(list.slice(1)); });
        });
        if (a.wrap && a.wrap.sq) b.appendChild(button("link", "Répondre à la question secrète", function () { olderSecret(list); }));
        if (K.lockOf(a) === "device" && a.lock.wrap) b.appendChild(button("link", "Utiliser Face ID", function () {
          faceKey(a.lock).then(function (k) { return moving(a, k); }).then(function () { next(list.slice(1)); }).catch(function () { older(list); });
        }));
        b.appendChild(button("link", "Plus tard", function () { next(list.slice(1)); }));
        p.focus();
      }
      function olderSecret(list) {
        var a = list[0], b = page("Retrouver tes fiches", "Réponds à la question de ce compte.");
        b.appendChild(el("div", "ask", a.wrap.sq.q));
        var r = field(b, "Ta réponse", "text", "off");
        submit(b, "Ajouter ces fiches", "Transfert…", function () {
          return unbox(answerKey(r.value), a.wrap.sq).catch(function () { throw { say: "Ce n'est pas la bonne réponse" }; })
            .then(function (k) { return moving(a, k); }).then(function () { next(list.slice(1)); });
        });
        b.appendChild(button("link", "Retour", function () { older(list); }));
        r.focus();
      }
      function moving(a, k) {
        page("Tes fiches arrivent", "On les ajoute à ton compte en ligne avec leurs photos. Garde l'app ouverte un instant.");
        var b = host.lastChild, left = false;
        var wait = window.setTimeout(function () {
          b.querySelector(".lead").textContent = "Ça prend un peu de temps. L'envoi continue pendant que tu utilises l'app, et reprend tout seul si tu la fermes.";
          b.appendChild(button("alt", "Continuer dans l'app", function () { left = true; done(null); }));
        }, 12000);
        return move(a, k).then(function (r) {
          window.clearTimeout(wait);
          // Déjà dans l'app : plus rien à afficher ici.
          return left ? new Promise(function () {}) : r;
        }, function (e) { window.clearTimeout(wait); if (left) return new Promise(function () {}); throw e; });
      }
      /* On propose, on n'impose pas. Refuser n'efface rien : la réponse est
         notée et les fiches restent proposées dans les Réglages. */
      function next(list) {
        if (!list.length) { done(null); return; }
        if (list[0].want) { bring(list); return; }       // déjà accepté, transfert coupé en route
        var a = list[0], n = countOld(a), who = (a.first + " " + a.last).trim(), many = oldAccounts(true).length > 1;
        var b = page(n > 1 ? "Garder tes " + n + " fiches ?" : "Garder ta fiche ?",
          (n > 1 ? "Elles sont" : "Elle est") + " sur cet appareil" + (many ? ", dans le compte de " + who : "") +
          (n > 1 ? ". On peut les ajouter" : ". On peut l'ajouter") + " à ton compte en ligne, avec les photos.");
        b.appendChild(button("go", n > 1 ? "Garder mes fiches" : "Garder ma fiche", function () {
          var x = K.accounts()[a.id] || a; x.want = true; delete x.kept; K.saveAccount(x);
          bring(list);
        }));
        b.appendChild(button("alt", "Commencer sans", function () {
          var x = K.accounts()[a.id] || a; x.kept = true; K.saveAccount(x);
          next(list.slice(1));
        }));
        b.appendChild(el("p", "fine", "Si tu commences sans, rien n'est effacé : tu pourras les ajouter plus tard dans Réglages."));
      }
      function bring(list) {
        var a = list[0], cur = null;
        try { cur = window.localStorage.getItem(K.keys.session); } catch (e) { cur = null; }
        // Le compte resté ouvert, sans verrou : sa clé est là, rien à demander.
        (cur === a.id && K.lockOf(a) === "none" ? K.recallKey() : Promise.resolve(null)).then(function (r) {
          if (!r) { older(list); return null; }
          return moving(a, r.key).then(function () { next(list.slice(1)); }, function () { stuck(list); });
        });
      }
      function stuck(list) {
        var b = page("Le transfert n'est pas terminé", "Tes fiches sont toujours sur cet appareil, rien n'est perdu. Vérifie ta connexion internet et réessaie.");
        b.appendChild(button("go", "Réessayer", function () { bring(list); }));
        b.appendChild(button("link", "Plus tard", function () { next(list.slice(1)); }));
      }

      function offline() {
        var b = page("Pas de connexion", "Lapse a besoin d'internet pour s'ouvrir la première fois sur cet appareil.");
        b.appendChild(button("go", "Réessayer", function () { window.location.reload(); }));
      }

      ({ welcome: welcome, unlock: unlock, move: next, offline: offline, finish: function () { signIn(me && me.email); } })[first](arg);
    });
  }

  function faceKey(lock) {
    return K.deviceGet(lock).then(function (cred) {
      if (!cred) throw fail("annulé");
      var bytes = K.prfOf(cred);
      if (!bytes) throw fail("prf");
      return K.prfLock(bytes).then(function (l) { return K.disclose(l, lock.wrap); });
    });
  }
  function openWithFace() {
    if (acc.lock.wrap) return faceKey(acc.lock);
    return K.deviceGet(acc.lock).then(function (cred) {
      if (!cred) throw fail("annulé");
      return readKey(window.localStorage, KEEP);
    }).then(function (k) { if (!k) throw fail("clé absente"); return k; });
  }

  /* --------------------------------------------------------------- rappels
     Les rappels app fermée. Chaque appareil prépare le calendrier du compte :
     pour chaque jour de rappel, le texte à afficher, chiffré avec une clé que
     seuls tes appareils connaissent. Le serveur envoie ce texte le jour venu,
     à tous les appareils inscrits, sans pouvoir le lire. */
  var PUSH = C.push && C.push.url ? C.push.cle : "";   // la clé publique du programme d'envoi (serveur/worker.js)
  var PUSH_KEY = "lapse-push-v1";          // cet appareil : son nom, ce qu'il a déjà envoyé
  function pushState() { return K.readJSON(PUSH_KEY, {}); }
  function savePush(v) { K.writeJSON(PUSH_KEY, v); }
  function tell(method, path, body) {
    return me.getIdToken().then(function (t) {
      return fetch(C.push.url + path, { method: method, headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    }).then(function (r) { if (!r.ok) throw fail("rappels " + r.status); });
  }
  function canPush() {
    return !!PUSH && "PushManager" in window && "Notification" in window && "serviceWorker" in navigator && window.isSecureContext;
  }
  // La clé des rappels vit avec les fiches, chiffrée comme elles.
  function inbox() {
    var path = prefix() + "rappels/cle";
    if (!data[path] || !data[path].k) {
      data[path] = { k: K.b64(window.crypto.getRandomValues(new Uint8Array(32))) };
      write(path);
    }
    var k = data[path].k;
    return K.withNotes("readwrite", function (st) { st.put(k, "inbox"); }).catch(nothing).then(function () { return k; });
  }
  function dayBefore(iso, n) {
    var p = iso.split("-"), d = new Date(Date.UTC(+p[0], p[1] - 1, p[2] - n));
    return d.toISOString().slice(0, 10);
  }
  function todayISO() {
    var d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
  }
  function calendar(entries) {
    var days = {}, now = todayISO();
    entries.forEach(function (e) {
      var steps = (e.leads || []).concat([0]).filter(function (t, i, l) { return t >= 0 && l.indexOf(t) === i; });
      [e.due].concat(e.then || []).forEach(function (due) {
        steps.forEach(function (t) {
          var d = dayBefore(due, t);
          if (d >= now) (days[d] = days[d] || []).push({ id: e.id, title: String(e.title || "").slice(0, 80), what: e.what, due: due, step: t });
        });
      });
    });
    return Object.keys(days).sort().slice(0, 300).map(function (d) {
      var l = days[d].sort(function (a, b) { return a.step - b.step || (a.id < b.id ? -1 : 1); });
      return { d: d, box: { n: l.length, list: l.slice(0, 5) } };
    });
  }
  var planning = Promise.resolve(), latest = null;
  // Renvoyé quand il change, et au moins une fois par semaine.
  function plan(entries) {
    if (!PUSH) return Promise.resolve();
    latest = entries;
    planning = planning.then(ready).then(inbox).then(function (k) {
      var list = calendar(entries), st = pushState();
      return subtle.digest("SHA-256", new TextEncoder().encode([me.uid, k, Math.floor(Date.now() / 6048e5), JSON.stringify(list)].join("|"))).then(function (h) {
        var mark = K.b64(h);
        if (st.plan === mark) return null;          // rien de nouveau à préparer
        return K.importRaw(K.unb64(k)).then(function (key2) {
          return Promise.all(list.map(function (x) { return seal(x.box, key2).then(function (b) { return [x.d, b.iv + "." + b.e]; }); }));
        }).then(function (all) {
          var days = {};
          all.forEach(function (x) { days[x[0]] = x[1]; });
          return tell("PUT", "/calendrier", { days: days });
        }).then(function () {
          // Noté seulement une fois reçu : sans réseau, on recommencera.
          var s = pushState(); s.plan = mark; savePush(s);
        });
      });
    }).catch(nothing);
    return planning;
  }
  // Inscrit cet appareil. Refait chaque semaine : l'adresse peut changer.
  function enlist() {
    if (!canPush() || Notification.permission !== "granted") return Promise.resolve(false);
    return ready().then(inbox).then(function () { return navigator.serviceWorker.ready; }).then(function (reg) {
      return reg.pushManager.getSubscription().then(function (s) {
        return s || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: K.unb64(PUSH.replace(/-/g, "+").replace(/_/g, "/") + "=") });
      });
    }).then(function (s) {
      var j = s.toJSON(), st = pushState(), mark = [me.uid, j.endpoint, Math.floor(Date.now() / 6048e5)].join("|");
      if (!st.id) st.id = "a" + newId("");
      if (st.sub === mark) { welcome(); return true; }
      savePush(st);
      return tell("PUT", "/appareil", { id: st.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }).then(function () {
        var x = pushState(); x.sub = mark; savePush(x);
        welcome();
        return true;
      });
    }).catch(function () { return false; });
  }
  // Une notification à cet appareil, par le vrai circuit : elle arrive en dix secondes.
  function ring(box) {
    return inbox().then(function (k) { return K.importRaw(K.unb64(k)); }).then(function (k) { return seal(box, k); })
      .then(function (b) { return tell("PUT", "/essai", { id: pushState().id, texte: b.iv + "." + b.e }); });
  }
  // La bienvenue : une seule fois par appareil, à sa première inscription.
  // Si elle ne part pas (réseau coupé), elle est retentée à la prochaine.
  var greeting = false;
  function welcome() {
    if (greeting || pushState().hi) return;
    greeting = true;
    ring({ n: 0, list: [], title: "👋 Bienvenue dans Lapse !",
      say: "Notifications activées 🔔 Je te préviens avant la fin de tes garanties 🧾, abonnements 💳, dates de péremption 🥫 et entretiens 🔧, même app fermée." })
      .then(function () { var s = pushState(); s.hi = 1; savePush(s); }, nothing).then(function () { greeting = false; });
  }
  // Ce qui reste noté quand l'appareil est retiré : la bienvenue ne revient pas.
  function bare(id) {
    var st = pushState(), out = {};
    if (id && st.id) out.id = st.id;
    if (st.hi) out.hi = 1;
    return out;
  }
  // Retire cet appareil : notifications coupées, ou déconnexion.
  function delist() {
    var st = pushState(), here = Promise.resolve();
    if (st.sub && me) {
      // Sans réseau, tant pis : l'adresse est annulée juste après sur l'appareil,
      // et le programme d'envoi l'oubliera à son prochain essai.
      here = Promise.race([tell("DELETE", "/appareil/" + st.id).catch(nothing), new Promise(function (ok) { window.setTimeout(ok, 1500); })]);
    }
    savePush(bare(true));
    return here.then(quiet);
  }
  function quiet() {
    if (!PUSH) return Promise.resolve();
    return K.withNotes("readwrite", function (st) { st.delete("inbox"); st.delete("ouvrir"); st.put([], "schedule"); }).catch(nothing).then(K.swReg).then(function (reg) {
      return reg && reg.pushManager ? reg.pushManager.getSubscription().then(function (s) { return s ? s.unsubscribe() : null; }) : null;
    }).catch(nothing);
  }
  (function () {
    var api = window.__lapseNotify;
    if (!api || !PUSH) return;
    var enable = api.enable, disable = api.disable, sync = api.sync;
    api.perDevice = true;                  // le bouton ne vaut que pour cet appareil
    api.closed = canPush;                  // prévient même app fermée
    api.plan = plan;
    api.enlist = enlist;
    window.addEventListener("online", function () { if (me && latest && !leaving) { plan(latest); if (pushState().id) enlist(); } });
    api.enable = function () { return enable.call(api).then(function (ok) { return ok ? enlist().then(function () { return true; }) : false; }); };
    api.disable = function () { return disable.call(api).then(delist); };
    api.sync = function (l) { return sync.call(api, l).then(enlist); };
  })();

  /* --------------------------------------------------------------- partage
     Une copie d'une fiche et de ses fichiers, pour un autre compte Lapse.
     Chaque compte a une paire de clés : la publique est dans l'annuaire, sous
     l'empreinte de l'adresse e-mail ; la privée est rangée avec les fiches,
     chiffrée comme elles. Chaque envoi a sa propre clé, que seul le
     destinataire peut recalculer. La clé du compte ne sort jamais.

       annuaire/{SHA-256 de l'e-mail}   à qui écrire, et avec quelle clé publique
       partages/{id}                    qui, à qui, état, fiche et nom chiffrés
       partages/{id}/parts/{n}          les fichiers chiffrés, en morceaux
       users/{uid}/docs/partages~{id}   chez l'expéditeur : à qui, quelle fiche

     États : envoi (les morceaux partent), attente, accepte, refuse, annule. */
  var SHARE_LIFE = 30 * 86400000, CURVE = { name: "ECDH", namedCurve: "P-256" };
  var sent = {}, got = {}, sentLive = false, gotLive = false, shareWatch = [], sending = {}, taking = {}, tidied = {}, lost = {};

  function utf(s) { return new TextEncoder().encode(s); }
  function shareRef(id) { return fs.collection("partages").doc(id); }
  function noteOf(id) { return prefix() + "partages/" + id; }
  function takenPath(id) { return prefix() + "profile/items/recu-" + id; }
  function myMail() { return String(me.email || "").trim().toLowerCase(); }
  function since(d) { return d.cree && d.cree.toMillis ? d.cree.toMillis() : Date.now(); }
  function late(d) { return Date.now() - since(d) > SHARE_LIFE; }
  function tellShares() { shareWatch.forEach(function (w) { w(); }); }
  function online() { return navigator.onLine === false ? Promise.reject(fail("réseau")) : Promise.resolve(); }
  function within(p, ms) {
    return new Promise(function (ok, no) {
      var t = window.setTimeout(function () { no(fail("réseau")); }, ms);
      p.then(function (v) { window.clearTimeout(t); ok(v); }, function (e) { window.clearTimeout(t); no(e); });
    });
  }
  // Tout est arrivé au serveur. Si plus rien n'aboutit pendant `ms`, c'est coupé.
  function landed(jobs, ms) {
    return new Promise(function (ok, no) {
      var left = jobs.length, t = null;
      function arm() { window.clearTimeout(t); t = window.setTimeout(function () { no(fail("réseau")); }, ms); }
      arm();
      jobs.forEach(function (j) {
        j.then(function () { left -= 1; if (left) arm(); else { window.clearTimeout(t); ok(); } }, function (e) { window.clearTimeout(t); no(e); });
      });
    });
  }
  function gone(e) { return !!e && (e.code === "permission-denied" || e.code === "not-found"); }

  /* La paire de clés, créée une seule fois. La transaction passe par le
     serveur : de deux appareils ouverts ensemble, le second reprend la paire
     du premier. */
  var pairing = null;
  function pair() {
    if (pairing) return pairing;
    var path = prefix() + "partage/cle", ref = home().collection("docs").doc(toId(path)), have = data[path];
    pairing = (have && have.priv ? Promise.resolve(have) : online().then(function () {
      return subtle.generateKey(CURVE, true, ["deriveBits"]);
    }).then(function (p) {
      return Promise.all([subtle.exportKey("jwk", p.privateKey), subtle.exportKey("raw", p.publicKey)]);
    }).then(function (r) {
      var fresh = { priv: { kty: "EC", crv: "P-256", d: r[0].d, x: r[0].x, y: r[0].y }, pub: K.b64(r[1]) };
      return seal(fresh).then(function (b) {
        return within(fs.runTransaction(function (t) {
          return t.get(ref).then(function (s) {
            if (s.exists) return s.data();
            t.set(ref, { e: b.e, iv: b.iv, at: stamp() });
            return null;
          });
        }), 30000);
      }).then(function (there) { return there ? unseal(there) : fresh; });
    })).then(function (v) {
      data[path] = v;
      return subtle.importKey("jwk", v.priv, CURVE, false, ["deriveBits"]).then(function (k) { return { priv: k, pub: v.pub }; });
    });
    pairing.catch(function () { pairing = null; });
    return pairing;
  }
  // L'e-mail est confirmé, et le jeton de connexion le dit aussi : les règles ne lisent que lui.
  function sure() {
    return (me.emailVerified ? Promise.resolve() : me.reload().catch(nothing)).then(function () {
      me = auth.currentUser || me;
      if (!me.emailVerified) throw fail("à confirmer");
      return me.getIdTokenResult();
    }).then(function (r) { return r.claims.email_verified ? null : me.getIdToken(true); });
  }
  function cardOf(mail) {
    return subtle.digest("SHA-256", utf(mail)).then(function (h) {
      var hex = [].map.call(new Uint8Array(h), function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("");
      return fs.collection("annuaire").doc(hex);
    });
  }
  var listed = false;
  function publish() {
    if (listed) return Promise.resolve();
    return Promise.all([pair(), sure()]).then(function (r) {
      return cardOf(myMail()).then(function (ref) {
        return ref.get({ source: "server" }).then(function (s) {
          var d = s.exists ? s.data() : {};
          return d.uid === me.uid && d.pub === r[0].pub ? null : ref.set({ uid: me.uid, pub: r[0].pub, at: stamp() });
        });
      });
    }).then(function () { listed = true; }).catch(nothing);
  }

  /* La clé d'un envoi : ECDH avec une clé d'un seul usage, puis HKDF. Le numéro
     du partage et les deux comptes y entrent : rien ne se rejoue ailleurs. */
  function shareKey(priv, pub, id, from, to) {
    return subtle.importKey("raw", pub, CURVE, false, []).then(function (p) {
      return subtle.deriveBits({ name: "ECDH", public: p }, priv, 256);
    }).then(function (bits) { return subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]); }).then(function (h) {
      return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: utf(id), info: utf("lapse-partage-1|" + from + "|" + to) },
        h, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    });
  }
  // `role` dit ce qu'est la boîte : un nom ne peut pas être présenté comme une fiche.
  function lockUp(k, role, buf) {
    var iv = window.crypto.getRandomValues(new Uint8Array(12));
    return subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: utf(role) }, k, buf).then(function (enc) { return { iv: K.b64(iv), enc: enc }; });
  }
  function openUp(k, role, iv, enc) { return subtle.decrypt({ name: "AES-GCM", iv: K.unb64(iv), additionalData: utf(role) }, k, enc); }
  function lockText(k, role, v) { return lockUp(k, role, utf(JSON.stringify(v))).then(function (b) { return { e: K.b64(b.enc), iv: b.iv }; }); }
  function openText(k, role, b) { return openUp(k, role, b.iv, K.unb64(b.e)).then(function (x) { return JSON.parse(new TextDecoder().decode(x)); }); }

  /* Les fichiers d'abord, la demande ensuite : les règles lisent la demande
     pour savoir qui a le droit d'effacer ses morceaux. */
  function dropParts(ref, n) {
    var jobs = [];
    for (var i = 0; i < n; i++) jobs.push(ref.collection("parts").doc(String(i)).delete());
    return Promise.all(jobs);
  }
  function scrap(ref, n) { return Promise.all([dropParts(ref, n), ref.delete()]); }

  /* Le partage et son compteur partent ensemble : firestore.rules refuse l'un sans
     l'autre. Vingt partages, puis il faut que vingt-quatre heures soient passées
     depuis le premier ; c'est l'horloge du serveur qui le dit, pas celle du téléphone. */
  var SHARES = 20;
  function book(ref, d) {
    var q = fs.collection("quotas").doc(me.uid), seen = false, full = false;
    return fs.runTransaction(function (t) {
      return t.get(q).then(function (s) {
        var v = s.exists ? s.data() : null;
        seen = true; full = !!v && v.n >= SHARES;
        t.set(q, v && !full ? { n: v.n + 1, debut: v.debut, dernier: ref.id } : { n: 1, debut: stamp(), dernier: ref.id });
        t.set(ref, d);
      });
    }).catch(function (e) {
      if (gone(e) && full) throw fail("limite");
      // Les règles en ligne ne connaissent pas encore le compteur : comme avant.
      if (gone(e) && !seen) return ref.set(d);
      throw e;
    });
  }

  /* list : [{ slot: "receipt" | "receiptPdf", file: Blob }], déjà sans position. */
  function send(email, card, list, item) {
    var to = String(email || "").trim().toLowerCase(), ref = null, who = null, n = 0, begun = false;
    return ready().then(online).then(function () {
      if (to === myMail()) throw fail("soi");
      if (!list.length || list.some(function (x) { return x.file.size > MAX_FILE; })) throw fail("trop lourd");
      return sure();
    }).then(function () { return cardOf(to); }).then(function (c) {
      return within(c.get({ source: "server" }), 20000);
    }).then(function (s) {
      who = s.exists ? s.data() : null;
      if (!who) throw fail("inconnue");
      if (who.uid === me.uid) throw fail("soi");
      ref = fs.collection("partages").doc();
      sending[ref.id] = 1;
      return subtle.generateKey(CURVE, false, ["deriveBits"]);
    }).then(function (once) {
      return Promise.all([shareKey(once.privateKey, K.unb64(who.pub), ref.id, me.uid, who.uid), subtle.exportKey("raw", once.publicKey)]);
    }).then(function (r) {
      var k = r[0], Bytes = window.firebase.firestore.Blob;
      return Promise.all(list.map(function (x, i) {
        return x.file.arrayBuffer().then(function (buf) { return lockUp(k, "piece-" + i, buf); });
      })).then(function (locked) {
        var parts = [], pieces = locked.map(function (b, i) {
          var u = new Uint8Array(b.enc), count = Math.ceil(u.length / PART);
          for (var j = 0; j < count; j++) parts.push(u.slice(j * PART, (j + 1) * PART));
          return { slot: list[i].slot, iv: b.iv, n: count };
        });
        n = parts.length;
        return Promise.all([lockText(k, "fiche", { card: card, pieces: pieces }), lockText(k, "nom", (acc.first + " " + acc.last).trim())]).then(function (b) {
          begun = true;
          return landed([book(ref, { de: me.uid, mail: me.email, a: who.uid, etat: "envoi", cree: stamp(), eph: K.b64(r[1]), nom: b[1], fiche: b[0], n: n })], 30000);
        }).then(function () {
          return landed(parts.map(function (u, i) { return ref.collection("parts").doc(String(i)).set({ d: Bytes.fromUint8Array(u) }); }), 45000);
        });
      });
    }).then(function () {
      // À qui et quelle fiche : gardé chez soi, chiffré. Le serveur n'a pas à le savoir.
      var path = noteOf(ref.id);
      data[path] = { to: to, item: item, at: Date.now() };
      write(path);
      return landed([ref.update({ etat: "attente" })], 30000);
    }).then(function () {
      delete sending[ref.id];
      tellShares();
      // Prévenir est un plus : si ça rate, la demande l'attend quand même.
      if (PUSH) tell("PUT", "/partage", { a: who.uid }).catch(nothing);
      return { id: ref.id };
    }).catch(function (e) {
      if (ref) delete sending[ref.id];
      if (begun) { scrap(ref, n).catch(nothing); forgetNote(ref.id); }
      throw e;
    });
  }
  function forgetNote(id) {
    var path = noteOf(id);
    if (path in data) { delete data[path]; erase(path); }
    tellShares();
  }

  function cancelShare(id) {
    var ref = shareRef(id), n = 0;
    return online().then(function () {
      return within(fs.runTransaction(function (t) {
        return t.get(ref).then(function (s) {
          var d = s.data() || {};
          if (d.etat === "accepte" || d.etat === "refuse") throw fail("répondu");
          n = d.n || 0;
          if (d.etat !== "annule") t.update(ref, { etat: "annule" });
        });
      }), 30000);
    }).then(function () {
      scrap(ref, n).catch(nothing);
      forgetNote(id);
    });
  }

  // Les envois d'une fiche, le plus récent d'abord.
  function sentOf(item) {
    var pre = prefix() + "partages/";
    return Object.keys(data).filter(function (p) { return p.indexOf(pre) === 0 && data[p].item === item; }).map(function (p) {
      var id = p.slice(pre.length), v = data[p], d = sent[id], state = v.etat;
      if (!state && d) state = d.etat === "envoi" ? "attente" : d.etat;
      if (state === "attente" && late(d)) state = "expire";
      // Plus rien en ligne : l'autre compte a été supprimé, ou la demande est trop vieille.
      if (!state) state = sentLive && Date.now() - v.at > 60000 ? "expire" : "attente";
      return { id: id, to: v.to, at: v.at, state: state };
    }).filter(function (x) { return x.state !== "annule"; }).sort(function (a, b) { return b.at - a.at; });
  }

  /* Le ménage de l'expéditeur : envois coupés en route, réponses reçues,
     demandes trop vieilles. */
  function tidy() {
    Object.keys(sent).forEach(function (id) {
      var d = sent[id], ref = shareRef(id), path = noteOf(id), age = Date.now() - since(d);
      if (sending[id] || tidied[id]) return;
      if (d.etat === "envoi" && age < 900000) {          // peut-être un autre appareil, en plein envoi
        window.setTimeout(tidy, 900000 - age + 1000);
        return;
      }
      if (d.etat === "attente" && !late(d)) return;
      tidied[id] = 1;
      if (d.etat === "envoi" || d.etat === "annule") { scrap(ref, d.n).catch(nothing); forgetNote(id); return; }
      if (late(d)) {
        var done = Promise.resolve();
        if (path in data) { data[path].etat = d.etat === "attente" ? "expire" : d.etat; done = write(path).then(function () { return fs.waitForPendingWrites(); }); }
        done.then(function () { return scrap(ref, d.n); }).catch(nothing);
        return;
      }
      // Répondu : les fichiers partent, l'état reste lisible jusqu'aux trente jours.
      if (path in data && data[path].clean) return;
      dropParts(ref, d.n).then(function () { if (path in data) { data[path].clean = 1; write(path); } }).catch(nothing);
    });
  }

  /* ---- côté destinataire */
  function readShare(id, d) {
    if (got[id]) return Promise.resolve(got[id]);
    return pair().then(function (p) { return shareKey(p.priv, K.unb64(d.eph), id, d.de, me.uid); }).then(function (k) {
      return Promise.all([openText(k, "nom", d.nom), openText(k, "fiche", d.fiche)]).then(function (r) {
        var pieces = r[1].pieces.slice(0, 2), total = pieces.reduce(function (t, x) { return t + x.n; }, 0);
        if (!pieces.length || total !== d.n) throw fail("abîmé");
        return { id: id, name: String(r[0]).slice(0, 120), mail: d.mail, card: r[1].card, pieces: pieces, n: d.n, at: since(d), k: k };
      });
    });
  }
  function received() {
    return Object.keys(got).map(function (id) { return got[id]; }).filter(function (g) {
      return Date.now() - g.at < SHARE_LIFE && !(takenPath(g.id) in data);
    }).sort(function (a, b) { return b.at - a.at; });
  }
  function look(ref) {
    return within(ref.get({ source: "server" }), 20000).then(function (s) {
      if (!s.exists) throw fail("disparue");
      return s.data();
    }, function (e) { throw gone(e) ? fail("disparue") : e; });
  }
  // Seulement un PDF ou une image, d'après le contenu : jamais une page qui s'exécuterait ici.
  function safeType(u) {
    function has(at, t) { for (var i = 0; i < t.length; i++) if (u[at + i] !== t.charCodeAt(i)) return false; return true; }
    return has(0, "%PDF") ? "application/pdf" : u[0] === 0xFF && u[1] === 0xD8 ? "image/jpeg" : has(1, "PNG") ? "image/png"
      : has(0, "GIF8") ? "image/gif" : has(0, "RIFF") && has(8, "WEBP") ? "image/webp" : "";
  }
  /* L'iv vient du contenu : deux appareils qui acceptent ensemble écrivent
     exactement les mêmes morceaux, sans se mélanger. */
  function steadyIv(name, buf) {
    return subtle.digest("SHA-256", buf).then(function (h) { return subtle.digest("SHA-256", utf(name + "|" + K.b64(h))); })
      .then(function (h) { return new Uint8Array(h).slice(0, 12); });
  }
  function copyIn(ref, g, make) {
    var jobs = [], slots = {}, at = 0;
    for (var i = 0; i < g.n; i++) jobs.push(ref.collection("parts").doc(String(i)).get({ source: "server" }));
    return landed(jobs, 45000).then(function () { return Promise.all(jobs); }).then(function (parts) {
      var all = parts.map(function (p) { if (!p.exists) throw fail("disparue"); return p.data().d.toUint8Array(); });
      return Promise.all(g.pieces.map(function (x, i) {
        var mine = all.slice(at, at + x.n), out = new Uint8Array(mine.reduce(function (t, a) { return t + a.length; }, 0)), o = 0;
        at += x.n;
        mine.forEach(function (a) { out.set(a, o); o += a.length; });
        return openUp(g.k, "piece-" + i, x.iv, out).then(function (buf) {
          var type = safeType(new Uint8Array(buf)), id = "recu-" + g.id + "-" + i;
          if (!type) throw fail("abîmé");
          slots[x.slot === "receiptPdf" ? "receiptPdf" : "receipt"] = id;
          return steadyIv(id, buf).then(function (iv) { return { id: id, iv: iv, blob: new Blob([buf], { type: type }) }; });
        });
      }));
    }).then(function (files2) {
      var body = make(g.card, slots);
      return files2.reduce(function (p, f) { return p.then(function () { return putFile(f.id, f.blob, f.iv); }); }, Promise.resolve()).then(function () {
        // La fiche en dernier : si elle est là, ses fichiers sont partis avant elle.
        return docRef(takenPath(g.id)).set(body);
      });
    });
  }
  function copyOut(g) {
    docRef(takenPath(g.id)).delete();
    return Promise.all(g.pieces.map(function (x, i) { return files.delete("recu-" + g.id + "-" + i); })).catch(nothing);
  }
  // Ce que le serveur a vraiment reçu : la fiche, les pièces et chaque morceau.
  function arrived(g) {
    return reread(home().collection("docs").doc(toId(takenPath(g.id))), 5).then(function (s) {
      if (!s.exists) throw fail("incomplet");
      return Promise.all(g.pieces.map(function (x, i) {
        var id = "recu-" + g.id + "-" + i;
        return reread(home().collection("files").doc(id), 5).then(function (f) {
          if (!f.exists) throw fail("incomplet");
          var jobs = [];
          for (var j = 0; j < f.data().n; j++) jobs.push(reread(home().collection("parts").doc(id + "-" + j), 5));
          return Promise.all(jobs);
        }).then(function (l) { if (l.some(function (p) { return !p.exists; })) throw fail("incomplet"); });
      }));
    });
  }
  function answerShare(ref, state) {
    return within(fs.runTransaction(function (t) {
      return t.get(ref).then(function (s) {
        var d = s.data();
        if (d && d.etat === state) return;
        if (!d || d.etat !== "attente" || late(d)) throw fail("disparue");
        t.update(ref, { etat: state });
      });
    }), 30000).catch(function (e) { throw gone(e) ? fail("disparue") : e; });
  }
  function finishShare(g) {
    var ref = shareRef(g.id), path = takenPath(g.id);
    return (chains[path] || Promise.resolve()).then(function () { return within(settle(true), 300000); })
      .then(function () { return arrived(g); })
      .then(function () { return answerShare(ref, "accepte"); })
      .then(function () { drop(g.id); dropParts(ref, g.n).catch(nothing); });
  }
  // Répondue ou annulée : une liste en retard ne doit pas la faire revenir.
  function drop(id) { lost[id] = 1; delete got[id]; tellShares(); }
  function acceptShare(id, make) {
    var g = got[id], ref = shareRef(id), mine = false;
    if (taking[id]) return taking[id];
    if (!g) return Promise.reject(fail("disparue"));
    taking[id] = online().then(function () { return look(ref); }).then(function (d) {
      if (d.etat === "accepte") return null;               // un autre appareil l'a déjà fait
      if (d.etat !== "attente" || late(d)) throw fail("disparue");
      mine = !(takenPath(id) in data);
      return (mine ? copyIn(ref, g, make) : Promise.resolve()).then(function () { return finishShare(g); });
    }).catch(function (e) {
      if (!e || (e.message !== "disparue" && !gone(e))) throw e;
      // Accepté entre-temps ailleurs : c'est réussi. Annulé : la copie repart.
      return look(ref).then(function (d) { return d.etat === "accepte"; }, function (x) { if (x.message !== "disparue") throw x; return false; }).then(function (ok) {
        if (ok) return null;
        drop(id);
        return (mine && takenPath(id) in data ? copyOut(g) : Promise.resolve()).then(function () { throw fail("disparue"); });
      });
    }).then(function () { delete taking[id]; drop(id); return { item: "recu-" + id }; },
      function (e) { delete taking[id]; tellShares(); throw e; });
    return taking[id];
  }
  function refuseShare(id) {
    var g = got[id], ref = shareRef(id);
    if (!g) return Promise.reject(fail("disparue"));
    return online().then(function () { return answerShare(ref, "refuse"); }).then(function () {
      drop(id);
      dropParts(ref, g.n).catch(nothing);
    }, function (e) { if (e.message === "disparue") drop(id); throw e; });
  }

  /* Une demande annulée est aussitôt effacée du serveur, et la base peut tarder
     à le dire : elle resterait à l'écran. Tant que la liste vient de la mémoire
     de l'appareil, on redemande donc chaque demande au serveur. */
  var asking = 0;
  function recheck(wait) {
    window.clearTimeout(asking);
    asking = window.setTimeout(function () {
      if (!me || leaving) return;
      var ids = Object.keys(got).filter(function (id) { return !taking[id]; });
      if (!ids.length) return;
      if (navigator.onLine === false || document.hidden) { recheck(5000); return; }
      Promise.all(ids.map(function (id) {
        return look(shareRef(id)).then(function (d) { return d.etat !== "attente"; }, function (e) { return e.message === "disparue" ? true : null; }).then(function (off) {
          if (off && got[id] && !taking[id]) drop(id);
          return off;
        });
      })).then(function (l) { if (l.indexOf(null) >= 0) recheck(5000); });   // pas de réponse : on redemandera
    }, wait);
  }
  function openShares() {
    var all = fs.collection("partages"), turn = Promise.resolve();
    pair().then(publish).catch(nothing);
    window.addEventListener("online", function () { if (me && !leaving) publish(); });
    all.where("de", "==", me.uid).onSnapshot({ includeMetadataChanges: true }, function (snap) {
      sent = {};
      snap.forEach(function (d) { sent[d.id] = d.data({ serverTimestamps: "estimate" }); });
      if (!snap.metadata.fromCache) { sentLive = true; tidy(); }
      tellShares();
    }, nothing);
    all.where("a", "==", me.uid).where("etat", "==", "attente").onSnapshot({ includeMetadataChanges: true }, function (snap) {
      turn = turn.then(function () {
        return Promise.all(snap.docs.map(function (d) { return readShare(d.id, d.data({ serverTimestamps: "estimate" })).catch(nothing); }));
      }).then(function (l) {
        var now = {};
        l.forEach(function (g) { if (g && !lost[g.id]) now[g.id] = g; });
        got = now;
        if (!snap.metadata.fromCache) { gotLive = true; window.clearTimeout(asking); }
        else if (l.length) recheck(1500);
        tellShares();
        // « Accepter » coupé avant la fin : la copie est là, il reste à le dire.
        if (gotLive && navigator.onLine !== false) Object.keys(got).forEach(function (id) {
          if (!taking[id] && takenPath(id) in data) acceptShare(id, nothing).catch(nothing);
        });
      });
    }, nothing);
  }
  /* L'appui sur la notification : sw.js l'a noté. On attend d'être déverrouillé
     et d'avoir la demande ; la note ne s'efface qu'à ce moment-là. */
  function onTapped(fn) {
    function check() {
      return ready().then(function () { return K.withNotes("readonly", function (st) { return st.get("ouvrir"); }); }).then(function (at) {
        if (!at || Date.now() - at > 86400000) return null;
        var tries = 0;
        return new Promise(function (ok) {
          (function wait() { if (gotLive && (received().length || tries > 12) || tries > 40) ok(); else { tries += 1; window.setTimeout(wait, 250); } })();
        }).then(function () { return K.withNotes("readwrite", function (st) { st.delete("ouvrir"); }); }).then(function () { fn(); });
      }).catch(nothing);
    }
    check();
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", function (e) {
      // L'app verrouillée se recharge peut-être à cet instant : la note attendra la page suivante.
      if (e.data && e.data.type === "lapse-partage") window.setTimeout(check, 400);
    });
  }
  // Avec le compte partent son adresse dans l'annuaire, et les partages envoyés et reçus.
  function wipeShares() {
    var all = fs.collection("partages");
    function quietly(e) { if (!gone(e)) throw e; }
    function each(field, job) {
      return all.where(field, "==", me.uid).get({ source: "server" }).then(function (s) {
        return Promise.all(s.docs.map(function (d) { return job(d.ref, d.data()).catch(quietly); }));
      }, quietly);
    }
    return Promise.all([
      cardOf(myMail()).then(function (ref) { return ref.delete(); }).catch(quietly),
      each("de", function (ref, d) { return scrap(ref, d.n); }),
      each("a", function (ref, d) {
        if (d.etat === "envoi") return Promise.resolve();
        return (d.etat === "attente" && !late(d) ? ref.update({ etat: "refuse" }) : Promise.resolve()).then(function () { return scrap(ref, d.n); });
      })
    ]);
  }

  /* --------------------------------------------------------------- session */

  var session = null, leaving = false;
  function domReady() {
    return document.readyState === "loading"
      ? new Promise(function (ok) { document.addEventListener("DOMContentLoaded", ok); }) : Promise.resolve();
  }
  function leave() { leaving = true; forgetKeys(); return delist().then(function () { return auth.signOut(); }).then(function () { me = null; leaving = false; }); }

  function ready() {
    return session || (session = domReady().then(boot).then(function (u) {
      if (!u) return screens("welcome");
      acc = device()[u.uid] || null;
      if (!acc || !acc.wrap) return screens("finish");
      return readKey(window.sessionStorage, TAB).then(function (k) {
        if (k) return k;
        return K.lockOf(acc) === "none" ? readKey(window.localStorage, KEEP) : null;
      }).then(function (k) { return k ? rememberKey(k) : screens("unlock"); });
    }, function () { return screens("offline"); }).then(function () {
      return primeFiles();
    }).then(listen).then(function () {
      openShares();
      sweep();
      var old = oldAccounts();
      return old.length && navigator.onLine !== false ? screens("move", old) : null;
    }).then(function () { return acc; }));
  }

  /* Verrouillée, l'app se referme après cinq minutes hors de l'écran. */
  var hiddenAt = 0;
  document.addEventListener("visibilitychange", function () {
    if (!acc || !key || K.lockOf(acc) === "none") return;
    if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt >= 5 * 60000) {
      try { window.sessionStorage.removeItem(TAB); } catch (e) { /* ignore */ }
      window.location.reload();
    }
    hiddenAt = 0;
  });

  // Efface tout ce que le serveur garde des fiches, par paquets.
  function wipe() {
    function empty(name) {
      return home().collection(name).get({ source: "server" }).then(function (snap) {
        var refs = snap.docs.map(function (d) { return d.ref; }), jobs = [];
        while (refs.length) {
          var b = fs.batch();
          refs.splice(0, 400).forEach(function (r) { b.delete(r); });
          jobs.push(b.commit());
        }
        return Promise.all(jobs);
      });
    }
    return wipeShares().then(function () { return Promise.all(["docs", "files", "parts"].map(empty).concat(PUSH ? [tell("DELETE", "/compte").catch(nothing)] : [])); }).then(function () { savePush({}); return home().delete(); });
  }

  function reauth(password) {
    var cred = window.firebase.auth.EmailAuthProvider.credential(me.email, password);
    return me.reauthenticateWithCredential(cred).catch(function (e) {
      throw fail(/network/.test(e.code || "") ? "réseau" : /too-many/.test(e.code || "") ? "attente" : "mot de passe");
    });
  }

  var user = {
    online: true,
    id: function () { return ready().then(function (a) { return a.id; }); },
    me: function () {
      return ready().then(function (a) {
        return { id: a.id, name: (a.first + " " + a.last).trim(), avatarUrl: K.avatarFor(a), color: "#161616",
                 email: a.email, isOwner: true, canEdit: true, role: a.email };
      });
    },
    can: function () { return ready().then(function () { return true; }); },
    isOwner: function () { return ready().then(function () { return true; }); },
    canEdit: function () { return ready().then(function () { return true; }); },
    profiles: function () { return Promise.resolve({}); },
    name: function () { return ready().then(function (a) { return (a.first + " " + a.last).trim(); }); },
    avatarUrl: function () { return ready().then(K.avatarFor); },
    search: function () { return Promise.resolve([]); },
    email: function () { return ready().then(function (a) { return a.email; }); },

    /* Où en est l'envoi : { pending, error: "" | "plein" | "refus" }. */
    onSync: function (fn) { syncWatch.push(fn); fn(syncing); },
    verified: function () {
      return ready().then(function () { return me.reload().catch(nothing); }).then(function () {
        me = auth.currentUser || me;
        if (me.emailVerified) publish();
        return me.emailVerified;
      });
    },
    sendVerification: function () { return me.sendEmailVerification(); },

    /* Le partage avec un autre compte Lapse. */
    shares: {
      mail: myMail, send: send, cancel: cancelShare, sent: sentOf,
      received: received, accept: acceptShare, refuse: refuseShare, onTapped: onTapped,
      watch: function (fn) { shareWatch.push(fn); }
    },

    /* Les fiches restées sur l'appareil après un « Commencer sans ». */
    leftHere: function () { return oldAccounts(true).reduce(function (t, a) { return t + countOld(a); }, 0); },
    bringHere: function () { return screens("move", oldAccounts(true)); },

    signOut: function () { return leave().then(function () { window.location.reload(); }); },

    /* La nouvelle boîte est posée avant de changer le mot de passe : coupé au
       milieu, l'ancien comme le nouveau ouvrent toujours les fiches. */
    changePassword: function (oldPw, newPw) {
      return ready().then(function () { return reauth(oldPw); }).then(function () { return box(newPw, key); }).then(function (b) {
        return home().update({ "wrap.next": b }).then(function () { return me.updatePassword(newPw); }).then(function () {
          acc.wrap.next = b;
          return home().update({ "wrap.pass": b, "wrap.next": window.firebase.firestore.FieldValue.delete() });
        }).then(function () { acc.wrap.pass = b; delete acc.wrap.next; saveDevice(acc); });
      });
    },
    secretInfo: function () {
      return ready().then(function (a) { return { question: a.wrap.sq ? a.wrap.sq.q : "", questions: K.QUESTIONS.slice() }; });
    },
    setSecret: function (password, question, answer) {
      if (!String(question || "").trim()) return Promise.reject(fail("question"));
      if (K.normAnswer(answer).length < 2) return Promise.reject(fail("réponse"));
      return ready().then(function () { return openWith(password); }).then(function () { return box(answerKey(answer), key); }).then(function (b) {
        b.q = String(question).trim().slice(0, 120);
        return home().update({ "wrap.sq": b }).then(function () { acc.wrap.sq = b; saveDevice(acc); return { question: b.q }; });
      });
    },
    lockInfo: function () {
      return Promise.all([ready(), K.deviceAvailable()]).then(function (r) {
        return { mode: K.lockOf(acc), device: !!r[1], strong: !!(acc.lock && acc.lock.wrap) };
      });
    },
    setLock: function (mode, password) {
      return ready().then(function () { return openWith(password); }).then(function () {
        return mode === "device" ? K.enrollDevice(acc, key) : mode === "password" ? { mode: "password" } : null;
      }).then(function (lock) {
        if (lock) acc.lock = lock; else delete acc.lock;
        saveDevice(acc);
        return rememberKey(key);
      }).then(function () { return { mode: K.lockOf(acc), strong: !!(acc.lock && acc.lock.wrap) }; });
    },
    /* Tout ce qui est en ligne d'abord, le compte en dernier : coupé au milieu,
       on peut se reconnecter et recommencer. */
    deleteAccount: function (password) {
      var ids = [];
      return ready().then(function () { return reauth(password); }).then(function () {
        leaving = true; ids = Object.keys(local);
        return wipe();
      }).then(function () { return Promise.all(ids.map(dropLocal)); }).then(function () { return me.delete(); }).then(function () {
        var all = device(); delete all[acc.id]; K.writeJSON(DEV_KEY, all);
        forgetKeys();
        return quiet();
      }).then(function () {
        window.location.reload();
      }).catch(function (e) { leaving = false; throw e; });
    }
  };

  function after(v) { return ready().then(function () { return v; }); }
  window.claude = {
    use: function (name) {
      if (name === "db") return after({ doc: docRef, collection: colRef });
      if (name === "assets") return after(files);
      if (name === "downloads") return after(K.downloads);
      if (name === "user") return Promise.resolve(user);
      if (name === "sample") return Promise.resolve(window.__lapseLocalSample || null);
      return Promise.resolve(null);
    }
  };
})();
