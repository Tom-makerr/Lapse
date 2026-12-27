/* Lapse — lecture de tickets sans modèle de langage
 *
 * Hors de claude.ai, personne ne lit le ticket à notre place. Ce fichier fait
 * le travail dans le navigateur, en deux temps :
 *
 *   1. OCR — Tesseract (WebAssembly), chargé à la demande, sur une image
 *      nettoyée : papier isolé, éclairage aplati, lignes redressées. La photo
 *      est lue deux fois avec des réglages différents, et jusqu'à cinq si un
 *      champ hésite : ce qui change d'une lecture à l'autre est signalé.
 *   2. Analyse — des règles écrites pour les tickets français : repérage de la
 *      date, du total, de l'enseigne, de l'article le plus cher, et déduction
 *      de la catégorie à partir de l'enseigne et du vocabulaire.
 *
 * Le tout est exposé sous la forme d'une capacité `sample`, pour que
 * l'application ne voie aucune différence avec la version claude.ai.
 */
(function () {
  "use strict";

  var TESSERACT = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";

  /* ------------------------------------------------------- enseignes */

  // Enseignes où l'on achète un bien durable : garantie légale de 2 ans.
  var DURABLE = [
    "DARTY", "FNAC", "BOULANGER", "ELECTRO DEPOT", "ELECTRO DÉPÔT", "CONFORAMA",
    "BUT", "IKEA", "LEROY MERLIN", "CASTORAMA", "BRICO DEPOT", "BRICO DÉPÔT",
    "BRICORAMA", "WELDOM", "MR BRICOLAGE", "DECATHLON", "INTERSPORT", "GO SPORT",
    "CULTURA", "MAISONS DU MONDE", "ALINEA", "LAPEYRE", "APPLE STORE",
    "SAMSUNG STORE", "LDLC", "MATERIEL.NET", "CDISCOUNT", "AMAZON", "NORAUTO",
    "FEU VERT", "MIDAS", "SPEEDY", "POINT S", "POINT P", "GEDIMAT", "TOUT FAIRE", "EUROMASTER", "ICOZA",
    "UBALDI", "BACK MARKET", "BACKMARKET", "RUE DU COMMERCE", "TOPACHAT", "GRosbill",
    "BRICOMARCHE", "BRICOMARCHÉ", "BRICOMAN", "TRUFFAUT", "JARDILAND", "BOTANIC", "GAMM VERT",
    "HABITAT", "ROCHE BOBOIS", "CAMIF", "MATELSOM", "MAISON DE LA LITERIE", "CUISINELLA",
    "SCHMIDT", "MOBALPA", "SPORT 2000", "SKIMIUM", "CYCLES", "ALLTRICKS",
    "MICROMANIA", "KING JOUET", "JOUE CLUB", "JOUÉCLUB", "LA GRANDE RECRE", "TOYS R US",
    "NATURE & DECOUVERTES", "NATURE ET DECOUVERTES",
    "AFFLELOU", "KRYS", "OPTIC 2000", "GRANDOPTICAL", "ATOL", "OPTICAL CENTER", "GENERALE D'OPTIQUE",
    "HISTOIRE D'OR", "MARC ORIAN", "CLEOR", "TOUT L'OR", "SAMSONITE", "DELSEY"
  ];

  // Marques propres des enseignes : sur la ligne d'article, elles donnent la
  // marque de la fiche autant que « Samsung » ou « Bosch ».
  var PRIVATE_LABELS = [
    "Quechua", "Kalenji", "Kiprun", "Btwin", "B'Twin", "Rockrider", "Riverside", "Triban", "Van Rysel",
    "Domyos", "Kipsta", "Tribord", "Olaian", "Itiwit", "Artengo", "Forclaz", "Simond", "Nabaiji",
    "Inesis", "Elops", "Oxelo", "Wedze", "Solognac", "Caperlan", "Newfeel", "Aptonia", "Corength",
    "Perfly", "Kuikma", "Geonaute", "Dexter", "Sensea", "Equation", "Naterial", "Inspire", "Lexman",
    "Delinia", "Spaceo", "GoodHome", "Mac Allister", "Erbauer", "Titan", "Essentielb", "Listo",
    "Valberg", "Oceanic", "Proline", "Qilive", "Selecline", "Parkside", "Silvercrest"
  ];

  // Enseignes où il n'y a presque jamais de date à suivre.
  // Jamais de nom ambigu ici : « TOTAL » figure sur tous les tickets du monde.
  var CONSUMABLE = [
    "MCDONALD", "BURGER KING", "KFC", "QUICK", "SUBWAY", "DOMINO", "PIZZA",
    "STARBUCKS", "BRIOCHE DOREE", "BRIOCHE DORÉE", "BOULANGERIE", "PATISSERIE",
    "TOTALENERGIES", "ESSO", "SHELL", "AVIA", "REPSOL", "CEPSA", "STATION SERVICE",
    "SNCF", "RATP", "UBER", "TABAC", "BRASSERIE", "RESTAURANT", "TRAITEUR",
    "BOUCHERIE", "PRIMEUR", "CREPERIE", "CRÊPERIE", "SUSHI", "KEBAB"
  ];

  // Et quelques mots du corps du ticket qui trahissent un plein ou un repas.
  var CONSUMABLE_WORDS = /\bSP95\b|\bSP98\b|\bE10\b|GAZOLE|GASOIL|SANS PLOMB|CARBURANT|\bMENU\b|FORMULE MIDI|SUR PLACE|A EMPORTER|À EMPORTER/;

  // Enseignes de courses : tout dépend de ce qu'on y a acheté.
  var GROCERY = [
    "CARREFOUR", "LECLERC", "E.LECLERC", "INTERMARCHE", "INTERMARCHÉ", "SUPER U",
    "HYPER U", "U EXPRESS", "AUCHAN", "CASINO", "MONOPRIX", "FRANPRIX", "LIDL",
    "ALDI", "NETTO", "CORA", "GRAND FRAIS", "PICARD", "BIOCOOP", "NATURALIA"
  ];

  // Enseignes où le ticket vaut surtout comme preuve d'échange.
  var KEEPSAKE = [
    "ZARA", "H&M", "H & M", "UNIQLO", "PRIMARK", "KIABI", "CELIO", "JULES",
    "JENNYFER", "PULL&BEAR", "BERSHKA", "MANGO", "GEMO", "GÉMO", "CHAUSSEA",
    "ERAM", "ANDRE", "ANDRÉ", "COURIR", "FOOT LOCKER", "SNIPES", "ACTION",
    "GIFI", "CENTRAKOR", "LA FOIR'FOUILLE", "NOZ", "STOKOMANI"
  ];

  // Le logo de l'enseigne est un dessin : l'OCR ne le lit presque jamais.
  // Le reste du ticket la trahit quand même : son numéro national, son site.
  var SIGNATURES = [
    [/0\s?9\s?7\s?8\s?9\s?[78]\s?0\s?9\s?[78]\s?0|DARTY\s?\.\s?(?:COM|FR)|DARTY\s?MAX/, "DARTY"],
    [/FNAC\s?\.\s?(?:COM|FR)|ADHERENT FNAC|CARTE FNAC/, "FNAC"],
    [/BOULANGER\s?\.\s?(?:COM|FR)/, "BOULANGER"],
    [/LEROYMERLIN\s?\.\s?FR/, "LEROY MERLIN"],
    [/CASTORAMA\s?\.\s?FR/, "CASTORAMA"],
    [/DECATHLON\s?\.\s?(?:COM|FR)/, "DECATHLON"],
    [/IKEA\s?\.\s?(?:COM|FR)|IKEA FAMILY/, "IKEA"],
    [/ELECTRODEPOT\s?\.\s?FR/, "ELECTRO DEPOT"],
    [/CONFORAMA\s?\.\s?FR/, "CONFORAMA"],
    [/LDLC\s?\.\s?COM/, "LDLC"],
    [/CDISCOUNT\s?\.\s?COM/, "CDISCOUNT"],
    [/AMAZON\s?\.\s?(?:FR|COM)/, "AMAZON"]
  ];

  // Marques d'objets : leur nom sur la ligne d'article dit qu'il y a une
  // garantie à suivre, et donne la marque de la fiche.
  var MAKERS = [
    "Logitech", "Apple", "Samsung", "Sony", "Philips", "Bosch", "Siemens", "Whirlpool",
    "Beko", "LG", "Xiaomi", "Huawei", "Oppo", "Google", "Microsoft", "Nintendo", "HP",
    "Dell", "Lenovo", "Asus", "Acer", "MSI", "Canon", "Epson", "Brother", "Nikon",
    "GoPro", "JBL", "Bose", "Sennheiser", "Marshall", "Sonos", "Dyson", "Rowenta",
    "Moulinex", "Tefal", "Seb", "Krups", "Nespresso", "Delonghi", "De'Longhi",
    "Kenwood", "KitchenAid", "Braun", "Remington", "Babyliss", "Electrolux", "Miele",
    "Candy", "Hoover", "Indesit", "Haier", "Hisense", "TCL", "Panasonic", "Toshiba",
    "Sharp", "Garmin", "Fitbit", "Razer", "Corsair", "SteelSeries", "HyperX",
    "Anker", "Belkin", "Kingston", "SanDisk", "Seagate", "Western Digital", "Netgear",
    "TP-Link", "Makita", "Ryobi", "Black+Decker", "Black & Decker", "Dewalt",
    "Karcher", "Kärcher", "Thomson", "Fairphone", "OnePlus", "Honor", "Realme",
    "Beats", "Jabra", "Bang & Olufsen", "Ultimate Ears", "Harman Kardon", "Teufel", "Polaroid",
    "Fujifilm", "Olympus", "DJI", "Ecovacs", "Roborock", "iRobot", "Calor", "Magimix", "Smeg",
    "Russell Hobbs", "Ninja", "Cecotec", "Vorwerk", "Thermomix", "AEG", "Liebherr", "Grundig",
    "Oral-B", "Wahl", "Dremel", "Stanley", "Einhell", "Worx", "Stihl", "Husqvarna", "Gardena",
    "Weber", "Seiko", "Casio", "Fossil", "Swatch", "Tissot", "Withings", "Amazfit", "Xbox",
    "PlayStation", "Meta", "Crosscall", "Motorola", "Nokia", "Vivo", "Cannondale", "Trek",
    "Giant", "Specialized", "Lapierre", "Moustache", "Gitane", "Eastpak", "Samsonite", "Delsey",
    "Ray-Ban", "Oakley", "Michelin", "Bridgestone", "Continental", "Pirelli", "Goodyear",
    "Dunlop", "Hankook", "Varta", "Bosch", "Tempur", "Emma", "Simmons", "Bultex", "Epeda", "Dunlopillo"
  ];
  MAKERS = MAKERS.concat(PRIVATE_LABELS);

  // Mots d'articles qui ont une garantie, même à petit prix.
  var GOODS = /\bSOURIS\b|CLAVIER|CASQUE|ECOUTEUR|ENCEINTE|CHARGEUR|BATTERIE EXTERNE|POWERBANK|SMARTPHONE|TELEPHONE|PORTABLE|ORDINATEUR|\bPC\b|TABLETTE|\bTV\b|TELEVISEUR|\bECRAN\b|MONITEUR|CONSOLE|MANETTE|IMPRIMANTE|APPAREIL PHOTO|CAMERA|OBJECTIF|MONTRE|ASPIRATEUR|ROBOT|MIXEUR|BLENDER|CAFETIERE|EXPRESSO|BOUILLOIRE|GRILLE.PAIN|FRITEUSE|MICRO.ONDES|\bFOUR\b|PLAQUE|HOTTE|REFRIGERATEUR|FRIGO|CONGELATEUR|LAVE.LINGE|LAVE.VAISSELLE|SECHE.LINGE|SECHE.CHEVEUX|LISSEUR|RASOIR|TONDEUSE|BROSSE A DENTS ELECTRIQUE|PERCEUSE|VISSEUSE|SCIE|PONCEUSE|NETTOYEUR|TROTTINETTE|\bVELO\b|DISQUE DUR|\bSSD\b|CLE USB|ROUTEUR|BOX WIFI|\bWEBCAM\b|MICROPHONE|BARRE DE SON|\bHUB\b|ADAPTATEUR|\bCABLE\b|RADIATEUR|VENTILATEUR|CLIMATISEUR|\bLAMPE\b|\bMATELAS\b|CANAPE|SOMMIER|\bLIT\b|ARMOIRE|COMMODE|\bTABLE\b|CHAISE|FAUTEUIL|BUREAU|ETAGERE|MEUBLE|CUISINE|VALISE|BAGAGE|POUSSETTE|SIEGE AUTO|LUNETTES|MONTURE|VERRES|\bPNEU|BATTERIE|AMPOULE|BARBECUE|PLANCHA|TAILLE.HAIE|SOUFFLEUR|DEBROUSSAILL|COUPE.BORDURE|OUTIL|MARTEAU|PERFORATEUR|MEULEUSE|COMPRESSEUR|ESCABEAU|ECHELLE|IPHONE|IPAD|MACBOOK|IMAC|AIRPODS|APPLE WATCH|GALAXY|PIXEL|\bPS5\b|\bPS4\b|SWITCH|KINDLE|LISEUSE|AIRFRYER|MACHINE A CAFE|CENTRALE VAPEUR|\bFER A REPASSER|BALANCE|THERMOSTAT|ALARME|CAMERA|INTERPHONE|SERRURE|ROBINET|MITIGEUR|CHAUFFE.EAU|BIJOU|BRACELET|COLLIER|TENTE|SAC A DOS|RAQUETTE|SKI|SNOWBOARD|TAPIS DE COURSE|HALTERE|KAYAK|PADDLE/;

  // Ce qui se mange, se boit ou s'use en quelques jours : jamais de garantie.
  var FOOD = /BOISSON|\bLAIT\b|\bPAIN\b|FROMAGE|YAOURT|BEURRE|OEUF|VIANDE|POULET|JAMBON|POISSON|FRUIT|LEGUME|POMME|BANANE|SALADE|TOMATE|PATES|\bRIZ\b|FARINE|SUCRE|CAFE MOULU|CAPSULES|\bTHE\b|BISCUIT|GATEAU|CHOCOLAT|BONBON|BIERE|\bVIN\b|SODA|\bEAU\b|JUS|CHIPS|SURGELE|PIZZA|SANDWICH|CROISSANT|BAGUETTE|PAPIER TOILETTE|ESSUIE.TOUT|LESSIVE|LIQUIDE VAISSELLE|SHAMPOING|DENTIFRICE|DEODORANT|COUCHES/;

  // Produits à date de péremption après ouverture (le pot ouvert « 12M »).
  var COSMETIC = /CREME|SERUM|SÉRUM|SHAMPOING|APRES.SHAMPOING|MASCARA|PARFUM|EAU DE TOILETTE|EAU DE PARFUM|LOTION|FOND DE TEINT|ROUGE A LEVRES|RAL\b|VERNIS|BAUME|SOIN|GEL DOUCHE|LAIT CORPS|DEMAQUILLANT|CORRECTEUR|POUDRE|FARD|CRAYON|SPF|SOLAIRE|HUILE/;

  // Enseignes de tout le reste : seulement pour bien nommer le vendeur.
  var OTHER_STORES = ["MONOPRIX", "PRINTEMPS", "GALERIES LAFAYETTE", "BHV", "LE BON MARCHE", "TATI", "LA HALLE",
    "VERTBAUDET", "OKAIDI", "ORCHESTRA", "AUBERT", "BOULANGER", "LEROY MERLIN", "ACTION", "HEMA", "FLYING TIGER",
    "SOSTRENE GRENE", "CASA", "GIBERT JOSEPH", "GIBERT JEUNE", "ZODIO", "DU BRUIT DANS LA CUISINE", "ALICE DELICE", "NORAUTO"];

  var PHARMA = ["PHARMACIE", "PARAPHARMACIE", "SEPHORA", "NOCIBE", "NOCIBÉ", "MARIONNAUD", "YVES ROCHER", "KIKO"];

  var MONTHS = {
    janvier: 1, janv: 1, jan: 1, fevrier: 2, février: 2, fevr: 2, févr: 2, fev: 2, mars: 3,
    avril: 4, avr: 4, mai: 5, juin: 6, juillet: 7, juil: 7, aout: 8, août: 8,
    septembre: 9, sept: 9, sep: 9, octobre: 10, oct: 10, novembre: 11, nov: 11,
    decembre: 12, décembre: 12, dec: 12, déc: 12
  };

  /* ------------------------------------------------- préparer la photo
   *
   * Un ticket photographié sur une table, de travers, dans l'ombre, se lit mal.
   * On isole le papier, on aplatit l'éclairage, on redresse les lignes et on
   * met les lettres à la taille que le lecteur préfère. La photo d'origine,
   * elle, est gardée telle quelle comme preuve. */
  var LETTER = 30;              // hauteur de lettre visée, en pixels
  var MAX_PIXELS = 11e6;        // au-delà, l'iPhone refuse le canevas

  function newCanvas(w, h) { var c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function freeCanvas(c) { if (c) { c.width = 0; c.height = 0; } }

  function boxBlur(a, w, h, r) {
    var t = new Float32Array(a.length), out = new Float32Array(a.length), x, y, s, n;
    for (y = 0; y < h; y++) {
      s = 0; n = 0;
      for (x = 0; x < Math.min(r, w); x++) { s += a[y * w + x]; n++; }
      for (x = 0; x < w; x++) {
        if (x + r < w) { s += a[y * w + x + r]; n++; }
        if (x - r - 1 >= 0) { s -= a[y * w + x - r - 1]; n--; }
        t[y * w + x] = s / n;
      }
    }
    for (x = 0; x < w; x++) {
      s = 0; n = 0;
      for (y = 0; y < Math.min(r, h); y++) { s += t[y * w + x]; n++; }
      for (y = 0; y < h; y++) {
        if (y + r < h) { s += t[(y + r) * w + x]; n++; }
        if (y - r - 1 >= 0) { s -= t[(y - r - 1) * w + x]; n--; }
        out[y * w + x] = s / n;
      }
    }
    return out;
  }
  function extreme(a, w, h, r, max) {
    var t = new Float32Array(a.length), out = new Float32Array(a.length), x, y, k, v, q;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      v = a[y * w + x];
      for (k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { q = a[y * w + k]; if (max ? q > v : q < v) v = q; }
      t[y * w + x] = v;
    }
    for (x = 0; x < w; x++) for (y = 0; y < h; y++) {
      v = t[y * w + x];
      for (k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { q = t[k * w + x]; if (max ? q > v : q < v) v = q; }
      out[y * w + x] = v;
    }
    return out;
  }
  // Le seuil qui sépare le mieux le clair du foncé.
  function threshold(a) {
    var H = new Float64Array(256), i, s = 0, wb = 0, sb = 0, best = -1, th = 128;
    for (i = 0; i < a.length; i++) { H[a[i] | 0]++; s += a[i] | 0; }
    for (i = 0; i < 256; i++) {
      wb += H[i];
      if (!wb) continue;
      var wf = a.length - wb;
      if (!wf) break;
      sb += i * H[i];
      var d = sb / wb - (s - sb) / wf, v = wb * wf * d * d;
      if (v > best) { best = v; th = i; }
    }
    return th;
  }

  // Le papier : la plus grande zone claire et peu colorée de la photo.
  function findPaper(img, W, H) {
    var sc = 420 / Math.max(W, H), w = Math.max(1, Math.round(W * sc)), h = Math.max(1, Math.round(H * sc)), i;
    var c = newCanvas(w, h), x = c.getContext("2d", { willReadFrequently: true });
    x.imageSmoothingQuality = "high";
    x.drawImage(img, 0, 0, w, h);
    var d = x.getImageData(0, 0, w, h).data, m = new Float32Array(w * h);
    freeCanvas(c);
    for (i = 0; i < m.length; i++) m[i] = Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
    m = extreme(extreme(m, w, h, 6, true), w, h, 6, false);
    var th = threshold(m), lab = new Int32Array(m.length), best = 0, bestN = 0, n = 0, st = [];
    function push(p) { if (m[p] > th && !lab[p]) { lab[p] = n; st.push(p); } }
    for (i = 0; i < m.length; i++) if (m[i] > th && !lab[i]) {
      n++;
      var cnt = 0;
      push(i);
      while (st.length) {
        var p = st.pop(), px = p % w;
        cnt++;
        if (px) push(p - 1);
        if (px < w - 1) push(p + 1);
        if (p >= w) push(p - w);
        if (p + w < m.length) push(p + w);
      }
      if (cnt > bestN) { bestN = cnt; best = n; }
    }
    var share = bestN / m.length, box = { x: 0, y: 0, w: W, h: H };
    if (share <= 0.1 || share >= 0.97) return { box: box, mask: null, cut: true };
    var L = new Int32Array(h), R = new Int32Array(h), top = 1e9, bot = -1, lef = 1e9, rig = -1;
    for (i = 0; i < h; i++) { L[i] = 1e9; R[i] = -1; }
    for (i = 0; i < m.length; i++) if (lab[i] === best) {
      var yy = i / w | 0, xx = i % w;
      if (xx < L[yy]) L[yy] = xx;
      if (xx > R[yy]) R[yy] = xx;
      top = Math.min(top, yy); bot = Math.max(bot, yy); lef = Math.min(lef, xx); rig = Math.max(rig, xx);
    }
    return { box: { x: lef / sc, y: top / sc, w: Math.min(W - lef / sc, (rig - lef + 1) / sc), h: Math.min(H - top / sc, (bot - top + 1) / sc) }, mask: { L: L, R: R, h: h, sc: sc }, cut: bot >= h - 2 };
  }

  // Gris, éclairage aplati, et tout ce qui dépasse du papier devient blanc.
  function flatten(img, paper, scale) {
    var box = paper.box, w = Math.round(box.w * scale), h = Math.round(box.h * scale);
    var c = newCanvas(w, h), ctx = c.getContext("2d", { willReadFrequently: true });
    w = c.width; h = c.height;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, box.x, box.y, box.w, box.h, 0, 0, w, h);
    var D = ctx.getImageData(0, 0, w, h).data, f = new Uint8ClampedArray(w * h), i, x, y;
    for (i = 0; i < f.length; i++) f[i] = D[i * 4] * 0.3 + D[i * 4 + 1] * 0.59 + D[i * 4 + 2] * 0.11;
    D = null;
    freeCanvas(c);
    var k = Math.max(1, Math.round(Math.max(w, h) / 500)), bw = Math.ceil(w / k), bh = Math.ceil(h / k), b = new Float32Array(bw * bh);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var q = (y / k | 0) * bw + (x / k | 0);
      if (f[y * w + x] > b[q]) b[q] = f[y * w + x];
    }
    b = boxBlur(extreme(extreme(b, bw, bh, 5, true), bw, bh, 5, false), bw, bh, 6);
    for (y = 0; y < h; y++) {
      var fy = Math.min(bh - 1.001, Math.max(0, y / k - 0.5)), iy = fy | 0, ay = fy - iy, dn = iy + 1 < bh ? bw : 0;
      for (x = 0; x < w; x++) {
        var fx = Math.min(bw - 1.001, Math.max(0, x / k - 0.5)), ix = fx | 0, ax = fx - ix, p = iy * bw + ix, r = ix + 1 < bw ? 1 : 0;
        var B = (b[p] * (1 - ax) + b[p + r] * ax) * (1 - ay) + (b[p + dn] * (1 - ax) + b[p + dn + r] * ax) * ay;
        f[y * w + x] = f[y * w + x] / Math.max(30, B) * 255;
      }
    }
    var M = paper.mask;
    if (M) for (y = 0; y < h; y++) {
      var my = Math.round((box.y + y / scale) * M.sc), l = 1e9, rr = -1;
      for (var t = -2; t <= 2; t++) {
        var z = my + t;
        if (z >= 0 && z < M.h && M.R[z] >= 0) { l = Math.min(l, M.L[z]); rr = Math.max(rr, M.R[z]); }
      }
      var from = ((l + 1) / M.sc - box.x) * scale, to = (rr / M.sc - box.x) * scale;
      for (x = 0; x < w; x++) if (x < from || x > to) f[y * w + x] = 255;
    }
    return { f: f, w: w, h: h };
  }

  // La hauteur des lettres : celle des taches noires les plus courantes.
  function letterHeight(P) {
    var f = P.f, w = P.w, h = P.h, on = new Uint8Array(f.length), i, hs = [], st = [];
    for (i = 0; i < f.length; i++) on[i] = f[i] < 165 ? 1 : 0;
    for (i = 0; i < on.length; i++) if (on[i] === 1) {
      var a = 1e9, b = -1, l = 1e9, r = -1, c = 0;
      st.push(i); on[i] = 2;
      while (st.length) {
        var p = st.pop(), y = p / w | 0, x = p % w;
        c++;
        if (y < a) a = y; if (y > b) b = y; if (x < l) l = x; if (x > r) r = x;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          var X = x + dx, Y = y + dy;
          if (X >= 0 && Y >= 0 && X < w && Y < h && on[Y * w + X] === 1) { on[Y * w + X] = 2; st.push(Y * w + X); }
        }
      }
      var bh = b - a + 1, bw = r - l + 1;
      if (bh >= 6 && bh < h / 12 && bw < bh * 2.2 && bw > bh * 0.12 && c > 8) hs.push(bh);
    }
    hs.sort(function (p, q) { return p - q; });
    return hs.length > 40 ? hs[hs.length * 0.6 | 0] : 0;
  }

  // La pente des lignes : l'angle où les lignes de texte se détachent le mieux.
  function slope(P, side) {
    var pts = [], x, y, w = side ? P.h : P.w, h = side ? P.w : P.h, k = Math.max(1, Math.round(P.w / 500));
    for (y = 1; y < h - 1; y += k) for (x = 1; x < w - 1; x += k) if (P.f[side ? x * P.w + y : y * P.w + x] < 150) pts.push(x, y);
    if (pts.length < 400) return 0;
    function score(a) {
      var t = Math.tan(a * Math.PI / 180), N = new Float32Array(Math.ceil((h + w) / k) + 2), s = 0, i;
      for (i = 0; i < pts.length; i += 2) {
        var r = ((pts[i + 1] - pts[i] * t + w * 0.25) / k) | 0;
        if (r >= 0 && r < N.length) N[r]++;
      }
      for (i = 1; i < N.length; i++) { var d = N[i] - N[i - 1]; s += d * d; }
      return s;
    }
    var best = 0, bs = -1, a, s;
    for (a = -12; a <= 12; a += 0.5) { s = score(a); if (s > bs) { bs = s; best = a; } }
    var mid = best;
    for (a = mid - 0.4; a <= mid + 0.41; a += 0.1) { s = score(a); if (s > bs) { bs = s; best = a; } }
    return best;
  }

  function loadImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("image")); };
      img.src = url;
    });
  }

  // Tout ce qui se mesure une seule fois sur la photo.
  function measurePhoto(img) {
    var W = img.naturalWidth || img.width, H = img.naturalHeight || img.height, paper = findPaper(img, W, H), b = paper.box;
    var pre = Math.min(1, 1600 / Math.max(b.w, 1), Math.sqrt(4e6 / (b.w * b.h)));
    var P = flatten(img, paper, pre);
    return { img: img, paper: paper, pre: pre, letter: letterHeight(P), angle: slope(P, false), side: slope(P, true), turn: 0 };
  }

  // L'image prête à lire, pour un réglage donné.
  function render(ph, o) {
    var b = ph.paper.box, size = o.size || LETTER, scale = ph.letter ? ph.pre * size / ph.letter : 1500 / b.w, i, x, y;
    scale = Math.max(0.35, Math.min(4, scale, Math.sqrt(MAX_PIXELS / (b.w * b.h))));
    var P = flatten(ph.img, ph.paper, scale), f = P.f, w = P.w, h = P.h;
    // Les logos blanc sur noir deviennent noir sur blanc.
    var g = Math.max(1, Math.round(size / 10)), gw = Math.ceil(w / g), gh = Math.ceil(h / g), dk = new Float32Array(gw * gh), nb = new Float32Array(gw * gh);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) { i = (y / g | 0) * gw + (x / g | 0); nb[i]++; if (f[y * w + x] < 128) dk[i]++; }
    for (i = 0; i < dk.length; i++) dk[i] /= nb[i];
    dk = boxBlur(dk, gw, gh, Math.round(size * 0.9 / g));
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) if (dk[(y / g | 0) * gw + (x / g | 0)] > 0.64) f[y * w + x] = 255 - f[y * w + x];
    // Un léger flou soude les points des tickets pâles, puis le gris redevient noir.
    if (o.blur) {
      var src = f;
      f = new Uint8ClampedArray(src.length);
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
        var s = 0, n = 0;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) if (y + dy >= 0 && y + dy < h && x + dx >= 0 && x + dx < w) { s += src[(y + dy) * w + x + dx]; n++; }
        f[y * w + x] = s / n;
      }
    }
    var c = newCanvas(w, h), ctx = c.getContext("2d"), id = ctx.createImageData(w, h), D = id.data, lo = o.lo, hi = o.hi;
    for (i = 0; i < f.length; i++) { D[i * 4] = D[i * 4 + 1] = D[i * 4 + 2] = (f[i] - lo) / (hi - lo) * 255; D[i * 4 + 3] = 255; }
    ctx.putImageData(id, 0, 0);
    var pad2 = 24, turn = o.turn == null ? ph.turn : o.turn, rad = (turn + (turn % 180 ? ph.side : -ph.angle)) * Math.PI / 180, co = Math.abs(Math.cos(rad)), si = Math.abs(Math.sin(rad));
    var out = newCanvas(Math.ceil(w * co + h * si) + 2 * pad2, Math.ceil(h * co + w * si) + 2 * pad2), z = out.getContext("2d");
    z.fillStyle = "#fff"; z.fillRect(0, 0, out.width, out.height);
    z.imageSmoothingQuality = "high";
    z.translate(out.width / 2, out.height / 2);
    z.rotate(rad);
    z.drawImage(c, -w / 2, -h / 2);
    freeCanvas(c);
    return out;
  }

  /* ------------------------------------------------- lecture sans préparation
   *
   * Secours : si la préparation échoue, la photo est lue presque telle quelle. */

  function toCanvas(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        // Un ticket se lit mal en dessous de ~1200 px de large.
        var target = Math.min(2200, Math.max(1200, img.width));
        var scale = target / img.width;
        if (scale > 3) scale = 3;
        var w = Math.round(img.width * scale);
        var h = Math.round(img.height * scale);
        var cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        var ctx = cv.getContext("2d", { willReadFrequently: true });
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, w, h);
        try {
          contrast(ctx, w, h);
        } catch (e) {
          // Canvas sali (image d'une autre origine) : on garde l'image brute.
        }
        resolve(cv);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("image"));
      };
      img.src = url;
    });
  }

  // Niveaux de gris, puis étirement du contraste sur les 2e et 98e centiles :
  // le gris délavé d'un ticket thermique redevient du noir sur blanc.
  function contrast(ctx, w, h) {
    var img = ctx.getImageData(0, 0, w, h);
    var px = img.data;
    var hist = new Uint32Array(256);
    var i;
    for (i = 0; i < px.length; i += 4) {
      var g = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) | 0;
      px[i] = px[i + 1] = px[i + 2] = g;
      hist[g]++;
    }
    var total = px.length / 4;
    var lowCut = total * 0.02;
    var highCut = total * 0.02;
    var acc = 0, lo = 0, hi = 255;
    for (i = 0; i < 256; i++) { acc += hist[i]; if (acc >= lowCut) { lo = i; break; } }
    acc = 0;
    for (i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= highCut) { hi = i; break; } }
    if (hi - lo < 24) { lo = 0; hi = 255; }
    var span = hi - lo;
    var lut = new Uint8Array(256);
    for (i = 0; i < 256; i++) {
      var v = Math.round(((i - lo) / span) * 255);
      lut[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    for (i = 0; i < px.length; i += 4) {
      var nv = lut[px[i]];
      px[i] = px[i + 1] = px[i + 2] = nv;
    }
    ctx.putImageData(img, 0, 0);
  }

  /* ----------------------------------------------------------- moteur OCR */

  var loading = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = TESSERACT;
      s.onload = function () {
        if (window.Tesseract) resolve(window.Tesseract);
        else reject(new Error("tesseract"));
      };
      s.onerror = function () { reject(new Error("cdn")); };
      document.head.appendChild(s);
      window.setTimeout(function () { if (!window.Tesseract) reject(new Error("timeout")); }, 45000);
    });
    loading.catch(function () { loading = null; });
    return loading;
  }

  function say(msg) {
    var n = document.getElementById("scanStatus");
    if (n) n.textContent = msg;
  }

  var workers = {}, stage = "Lecture du ticket…";
  function getWorker(lang) {
    if (workers[lang]) return workers[lang];
    if (lang === "fra") say("Préparation du lecteur de texte… (quelques secondes la première fois)");
    workers[lang] = loadTesseract().then(function (T) {
      return T.createWorker(lang, 1, {
        logger: function (m) {
          if (m.status === "recognizing text") say(stage + " " + Math.round((m.progress || 0) * 100) + " %");
          else if (m.status && m.status.indexOf("loading") === 0) say("Téléchargement du lecteur de texte…");
        }
      });
    });
    workers[lang].catch(function () { delete workers[lang]; });
    return workers[lang];
  }

  /* Les lectures successives d'une même photo. Deux suffisent quand elles sont
   * d'accord ; les suivantes ne servent que si un champ clé hésite. */
  var PASSES = [
    { lang: "fra", psm: "4", lo: 100, hi: 230, blur: 1 },
    { lang: "fra", psm: "6", lo: 110, hi: 240 },
    { lang: "eng", psm: "6", lo: 100, hi: 235, size: 26 },
    { lang: "fra", psm: "11", lo: 110, hi: 240 },
    { lang: "fra", psm: "4", lo: 70, hi: 215, size: 22 }
  ];

  function readPhoto(ph, o) {
    return getWorker(o.lang).then(function (w) {
      return w.setParameters({ tessedit_pageseg_mode: o.psm, preserve_interword_spaces: "1", user_defined_dpi: "300" }).then(function () {
        var cv;
        try { cv = ph.measured ? render(ph.measured, o) : ph.plain; } catch (e) { ph.measured = null; cv = ph.plain; }
        if (!cv) return toCanvas(ph.blob).then(function (c) { ph.plain = c; return w.recognize(c); });
        return w.recognize(cv).then(function (r) { if (cv !== ph.plain) freeCanvas(cv); return r; });
      });
    }).then(function (res) { return { text: (res && res.data && res.data.text) || "", confidence: (res && res.data && res.data.confidence) || 0 }; });
  }

  function openPhoto(blob) {
    return loadImage(blob).then(function (img) {
      var ph = { blob: blob, measured: null, plain: null };
      try { ph.measured = measurePhoto(img); } catch (e) { /* mémoire courte : lecture sans préparation */ }
      return ph;
    });
  }

  // Un texte qui a du sens porte des mots de ticket et des montants ; la
  // confiance du lecteur, elle, peut être haute sur trois lettres au hasard.
  var TICKET_WORDS = /TOTAL|\bTVA\b|MONTANT|CARTE|TICKET|FACTURE|MERCI|\bTEL\b|\bDATE\b|CAISSE|ARTICLE|CLIENT|SIRET|PAYER|\bEUR\b|EUROS|FRANCE|RUE|AVENUE|PLACE|VISITE|VENTE|VISA|MASTERCARD|FECHA|TARJETA|IMPORTE|RECEIPT|AMOUNT|SUMME|\bCHF\b/g;
  function sense(text) {
    var hits = {}, u = strip(text);
    (u.match(TICKET_WORDS) || []).forEach(function (w) { hits[w] = 1; });
    return 5 * Object.keys(hits).length + 2 * Math.min(8, (u.match(/\d[.,]\d{2}(?!\d)/g) || []).length);
  }

  // Première lecture. Si rien n'a de sens, la photo est peut-être en travers
  // ou à l'envers : un essai rapide dans chaque sens, et on garde le meilleur.
  function firstRead(ph) {
    return readPhoto(ph, PASSES[0]).then(function (a) {
      var base = sense(a.text);
      if (base >= 14 || !ph.measured) return a;
      var best = { turn: 0, score: base + 6 };
      stage = "Je cherche le sens du ticket…";
      return [270, 90, 180].reduce(function (p, turn) {
        return p.then(function () {
          if (best.turn && best.score >= 20) return;
          return readPhoto(ph, { lang: "fra", psm: "6", lo: 110, hi: 240, size: 22, turn: turn }).then(function (r) {
            var s = sense(r.text);
            if (s > best.score) best = { turn: turn, score: s };
          });
        });
      }, Promise.resolve()).then(function () {
        if (!best.turn || !ph.measured) return a;
        ph.measured.turn = best.turn;
        return readPhoto(ph, PASSES[0]);
      });
    });
  }

  // Les photos d'un ticket, lues autant de fois qu'il faut.
  function readAll(blobs) {
    var photos = [], reads = [], texts = [], conf = 0, most = blobs.length > 1 ? 3 : PASSES.length;
    function pass(n) {
      stage = n === 0 ? "Lecture du ticket…" : n === 1 ? "Deuxième lecture, pour comparer…" : "Un champ hésite, je relis…";
      say(stage);
      var parts = [];
      return blobs.reduce(function (p, blob, i) {
        return p.then(function () {
          if (n) return readPhoto(photos[i], PASSES[n]);
          return openPhoto(blob).then(function (ph) { photos[i] = ph; return firstRead(ph); });
        }).then(function (r) { parts.push(r.text); if (!n) conf += r.confidence / blobs.length; });
      }, Promise.resolve()).then(function () {
        var text = parts.length > 1 ? mergeParts(parts) : parts[0];
        texts.push(text);
        reads.push(readTicket(text));
      });
    }
    var started = Date.now();
    function next(n) {
      var res = reads.length > 1 ? combine(reads) : null;
      // Un vieux téléphone met longtemps : passé 25 secondes, on montre ce qu'on a.
      if (n > 1 && Date.now() - started > 25000) return Promise.resolve(res || combine(reads));
      if (n >= most || (res && !unsure(res))) return Promise.resolve(res || combine(reads));
      // Une relecture qui échoue (hors ligne, mémoire) n'efface pas les précédentes.
      return pass(n).catch(function (e) { if (!reads.length) throw e; }).then(function () { return next(n + 1); });
    }
    return next(0).then(function (res) {
      res.texts = texts;
      res.confidence = Math.round(conf);
      res.cut = photos.length > 0 && !!photos[photos.length - 1].measured && photos[photos.length - 1].measured.paper.cut;
      if (workers.eng) { workers.eng.then(function (w) { return w.terminate(); }).catch(function () {}); delete workers.eng; }
      photos.forEach(function (ph) { freeCanvas(ph.plain); });
      return res;
    });
  }

  function ocr(blob) {
    return openPhoto(blob).then(firstRead).then(function (r) { return r.text; });
  }

  /* --------------------------------------------------------- utilitaires */

  function strip(s) {
    return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
  }
  function pad(n) { return String(n).padStart(2, "0"); }
  function iso(y, m, d) { return y + "-" + pad(m) + "-" + pad(d); }

  function plausible(y, m, d, future) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    var now = new Date();
    var when = new Date(Date.UTC(y, m - 1, d));
    if (isNaN(when.getTime())) return false;
    if (when.getUTCMonth() !== m - 1) return false;
    var ahead = (when.getTime() - now.getTime()) / 86400000;
    if (ahead > (future ? 365 * 3 : 3)) return false;
    return ahead > -365 * 15;
  }

  // Toutes les dates du texte, la plus proche d'un mot-clé d'abord.
  function findDates(text, future) {
    var found = [];
    var re1 = /(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{2,4})/g;
    var m;
    while ((m = re1.exec(text))) {
      var y = +m[3];
      if (y < 100) y += y > 70 ? 1900 : 2000;
      if (plausible(y, +m[2], +m[1], future)) found.push({ at: m.index, date: iso(y, +m[2], +m[1]) });
    }
    var re2 = /(\d{1,2})\s+([A-Za-zéûôàÉÛÔÀ.]{3,10})\.?\s+(\d{4})/g;
    while ((m = re2.exec(text))) {
      var key = strip(m[2]).toLowerCase().replace(/\./g, "");
      var mo = MONTHS[key] || MONTHS[key.slice(0, 4)] || MONTHS[key.slice(0, 3)];
      if (mo && plausible(+m[3], mo, +m[1], future)) found.push({ at: m.index, date: iso(+m[3], mo, +m[1]) });
    }
    var re3 = /(\d{4})-(\d{2})-(\d{2})/g;
    while ((m = re3.exec(text))) {
      if (plausible(+m[1], +m[2], +m[3], future)) found.push({ at: m.index, date: iso(+m[1], +m[2], +m[3]) });
    }
    return found;
  }

  function todayISO() {
    var n = new Date();
    return iso(n.getFullYear(), n.getMonth() + 1, n.getDate());
  }

  function pickDateNear(text, hints, future) {
    var dates = findDates(text, future);
    if (!dates.length) return "";
    var up = strip(text);
    var now = todayISO();
    var best = null, bestScore = 1e9;
    dates.forEach(function (d) {
      var score = d.at;
      // Une échéance à venir ne peut pas être passée. La date de la facture,
      // elle, l'est toujours : sans ce garde-fou, c'est elle qui gagnait, en
      // haut du document.
      if (future && d.date < now) score += 1e6;
      hints.forEach(function (h) {
        var k = up.lastIndexOf(strip(h), d.at);
        if (k !== -1 && d.at - k < 60) score -= 1000;
      });
      if (score < bestScore) { bestScore = score; best = d; }
    });
    return best ? best.date : dates[0].date;
  }

  function pickDate(text) {
    return pickDateNear(text, ["DATE", "LE ", "ACHAT", "VENTE", "TICKET", "FACTURE", "COMMANDE"], false);
  }

  // Un montant, pas un pourcentage : « TVA 20.00% » n'est pas vingt euros.
  var AMOUNT = /(\d{1,3}(?:[  ]\d{3})*|\d+)[,.](\d{2})(?!\d)(?![.\/]\d)(?!\s*%)/g;

  // Lignes qui portent un montant sans être l'article acheté. Sur une facture
  // Fnac, l'éco-participation à 0,20 € ne doit jamais devenir « le produit ».
  var NOT_ARTICLE = /ECO.?PARTICIPATION|ECOPART|ECO.?TAXE|ECOTAXE|\bDEEE\b|\bD3E\b|SORECOP|COPIE PRIVEE|FRAIS DE PORT|FRAIS DE LIVRAISON|FRAIS DE DOSSIER|EMBALLAGE|CONSIGNE|ARRONDI|BON D.ACHAT|ACOMPTE|GARANTIE|ASSURANCE|PIECES DETACHEES/;

  function amountsIn(line) {
    var out = [];
    var m;
    AMOUNT.lastIndex = 0;
    while ((m = AMOUNT.exec(line))) {
      var whole = m[1];
      // « WAN28 549,00 » : le 28 appartient à la référence, pas au prix. Un
      // premier groupe collé à une lettre ne fait pas partie du nombre.
      var before = m.index > 0 ? line.charAt(m.index - 1) : "";
      var cut = whole.search(/[[  ]/);
      if (cut !== -1 && /[A-Za-zÀ-ÿ0-9-]/.test(before)) whole = whole.slice(cut + 1);
      var v = parseFloat(whole.replace(/[  ]/g, "") + "." + m[2]);
      if (isFinite(v) && v > 0 && v < 100000) out.push(v);
    }
    return out;
  }

  /* Un prix ne dépasse pas le total payé. « HP 15 599,00 » pour un total de
   * 599 € : le 15 est la fin du nom, le prix est 599 €. On retire donc les
   * premiers groupes de chiffres tant que le nombre est trop grand. Rend le
   * prix et ce qui a été retiré, ou null si rien ne tient sous le plafond. */
  function fitPrice(whole, cents, ceiling) {
    var g = whole.split(/\s/), cut = [];
    for (;;) {
      var v = parseFloat(g.join("") + "." + cents);
      if (!ceiling || v <= ceiling + 0.01) return { price: v, cut: cut };
      if (g.length < 2) return null;
      cut.push(g.shift());
    }
  }
  function pricesUnder(line, ceiling) {
    var out = [], m;
    AMOUNT.lastIndex = 0;
    while ((m = AMOUNT.exec(line))) {
      var whole = m[1], at = whole.search(/\s/);
      if (at !== -1 && m.index > 0 && /[A-Za-zÀ-ÿ0-9-]/.test(line.charAt(m.index - 1))) whole = whole.slice(at + 1);
      var f = fitPrice(whole, m[2], ceiling);
      if (f && f.price > 0 && f.price < 100000) out.push(f.price);
    }
    return out;
  }

  /* Le total payé.
   *
   * Sur une facture française, plusieurs totaux cohabitent : hors taxes, taxes,
   * toutes taxes comprises. Celui qui compte pour une fiche est ce qui a quitté
   * le compte, donc le TTC. On cherche d'abord les mots qui désignent un TTC
   * sans ambiguïté, et on lit le montant écrit **après** le mot — pas le dernier
   * de la ligne, car l'OCR agglutine volontiers plusieurs colonnes sur une seule.
   */
  var TTC_KEYS = ["NET A PAYER", "TOTAL TTC", "MONTANT TTC", "TOTAL GENERAL", "TOTAL A PAYER",
                  "A PAYER", "PAIEMENT", "MONTANT DU", "TOTAL CB", "TOTAL CLIENT", "TOTAL EUR"];
  var WEAK_KEYS = ["TOTAL", "MONTANT"];
  var HT_MARK = /\bHT\b|\bH\.T\b|HORS TAXE|BASE MARCH|TOTAL TAXES|\bTVA\b|TAXES\/|\/MARCH/;
  var NOISE = /RENDU|MONNAIE|REMISE|ECONOMIE|ESPECE|\bDONT\b|SOUS.TOTAL|ACOMPTE|\bAVOIR\b|FIDELITE/;

  // Le premier montant écrit après cette position. Si la ligne n'en porte aucun,
  // on regarde la suivante : les tableaux de facture débordent souvent d'une ligne.
  function amountAfter(lines, i, from) {
    var a = amountsIn(lines[i].slice(from));
    if (a.length) return a[0];
    if (amountsIn(lines[i]).length) return 0;
    if (i + 1 < lines.length) {
      var b = amountsIn(lines[i + 1]);
      if (b.length) return b[0];
    }
    return 0;
  }

  function totalFromKeys(lines, keys, guard) {
    var best = 0;
    for (var i = 0; i < lines.length; i++) {
      var up = strip(lines[i]);
      for (var k = 0; k < keys.length; k++) {
        var at = up.indexOf(keys[k]);
        if (at === -1) continue;
        // « Total HT » porte le même mot que « Total » : on tranche sur ce qui
        // suit immédiatement le mot-clé, pas sur la ligne entière.
        if (guard && (HT_MARK.test(up.slice(at, at + 24)) || NOISE.test(up.slice(at, at + 24)))) continue;
        var v = amountAfter(lines, i, at + keys[k].length);
        if (v > best) best = v;
      }
    }
    return best;
  }

  /* Le client paie la TVA : un sous-total n'est jamais le bon chiffre.
   *
   * Une facture d'abonnement montre volontiers sous-total, TVA et total. Si le
   * montant retenu, additionné à une TVA écrite ailleurs, tombe exactement sur
   * un autre montant du document, c'est ce dernier qui a quitté le compte.
   */
  function addVat(lines, picked) {
    if (!picked) return picked;
    var vat = 0;
    lines.forEach(function (l) {
      if (!/\bTVA\b|\bT\.V\.A\b|\bVAT\b/.test(strip(l))) return;
      amountsIn(l).forEach(function (v) { if (v > vat) vat = v; });
    });
    if (!vat) return picked;
    var target = picked + vat;
    var hit = 0;
    lines.forEach(function (l) {
      amountsIn(l).forEach(function (v) {
        if (Math.abs(v - target) < 0.02 && v > hit) hit = v;
      });
    });
    return hit || picked;
  }

  /* Le bon total, par ordre de confiance :
   *   3. ce qui reste à payer après remises (« Net à payer », « Total net ») ;
   *   2. le total TTC ;
   *   1. un « Total » seul.
   * Un montant qu'on retrouve sur la ligne de paiement (CB, carte…) gagne en
   * confiance : c'est ce qui a quitté le compte. Sous-total, HT, TVA, remises,
   * rendu de monnaie et espèces données ne sont jamais le total. */
  var RANKED = [
    { re: /NET A PAYER|TOTAL NET|TOTAL A PAYER|MONTANT A PAYER|MONTANT DU|TOTAL DU|(?:^|[^A-Z])A PAYER/, w: 3 },
    { re: /TOTAL TTC|MONTANT TTC|TOTAL GENERAL|TOTAL EUR|TOTAL CLIENT|TOTAL CB|TOTAL CARTE|TOTAL VENTE|TOTAL TICKET|TOTAL COMMANDE|TOTAL FACTURE/, w: 2 },
    { re: /(?:^|[^A-Z])TOTAL(?![A-Z])/, w: 1, guard: true }
  ];
  var PAY = /CARTE BANCAIRE|CARTE BLEUE|\bCB\b|\bVISA\b|MASTERCARD|\bAMEX\b|SANS CONTACT|PAIEMENT|REGLEMENT|\bCHEQUE\b|DEBIT|\bEMV\b|PAYE\b|MONTANT PAYE|APPLE PAY|GOOGLE PAY|PAYPAL/;

  function pickTotal(lines) {
    var cands = [], paid = [];
    lines.forEach(function (raw, i) {
      var up = strip(raw);
      if (PAY.test(up) && !/RENDU|MONNAIE|ESPECE|REMISE|AVOIR/.test(up)) paid = paid.concat(amountsIn(raw));
      for (var r = 0; r < RANKED.length; r++) {
        var m = RANKED[r].re.exec(up);
        if (!m) continue;
        var at = m.index + m[0].length;
        var before = up.slice(Math.max(0, m.index - 8), m.index + 1);
        if (/RESTE|SOUS|DONT/.test(before)) continue;
        var after = up.slice(m.index, m.index + 28);
        if (RANKED[r].guard && (HT_MARK.test(after) || NOISE.test(after) || /ARTICLE|LIGNE|POINT|ECONOMI|REMISE/.test(after))) continue;
        if (!RANKED[r].guard && /\bHT\b|HORS TAXE/.test(after)) continue;
        var v = amountAfter(lines, i, at);
        if (v > 0) cands.push({ v: v, w: RANKED[r].w, i: i });
        break;
      }
    });
    if (cands.length) {
      var best = null, bestScore = -1;
      cands.forEach(function (c) {
        var score = c.w * 10 + (paid.some(function (p) { return Math.abs(p - c.v) < 0.011; }) ? 5 : 0) + c.i / 1000;
        if (score > bestScore) { bestScore = score; best = c; }
      });
      return best.w >= 2 ? best.v : addVat(lines, best.v);
    }
    if (paid.length) return Math.max.apply(null, paid);
    var all = [];
    lines.forEach(function (l) {
      var up = strip(l);
      if (HT_MARK.test(up) || NOISE.test(up)) return;
      all = all.concat(amountsIn(l));
    });
    all.sort(function (x, y) { return y - x; });
    return all.length ? addVat(lines, all[0]) : 0;
  }

  // La marque écrite le plus tôt : « FNAC DARTY SERVICES » est une Fnac.
  // Un nom en mot entier : « CORA » n'est pas dans « DÉCORATION », ni
  // « ACTION » dans « TRANSACTION », ni « ESSO » dans « ACCESSOIRE ».
  var brandRe = {};
  function brandPattern(name) {
    var k = strip(name);
    if (!brandRe[k]) brandRe[k] = new RegExp("(?:^|[^A-Z0-9])" + k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+(?=[A-Z]$)/, "[ .]").replace(/ +/g, "\\s*") + "(?![A-Z0-9])");
    return brandRe[k];
  }
  function matchBrand(text, list) {
    var up = strip(text), best = "", at = Infinity;
    for (var i = 0; i < list.length; i++) {
      var m = brandPattern(list[i]).exec(up);
      if (m && m.index < at) { at = m.index; best = list[i]; }
    }
    return best;
  }

  // Éditeurs de services et d'abonnements. Séparés des enseignes de biens
  // durables : une facture iCloud ne doit pas devenir une garantie de deux ans.
  var SERVICES = [
    "APPLE", "ICLOUD", "GOOGLE", "YOUTUBE", "SPOTIFY", "DEEZER", "NETFLIX",
    "DISNEY", "CANAL+", "CANAL PLUS", "MICROSOFT", "ADOBE", "DROPBOX",
    "ORANGE", "SFR", "BOUYGUES", "SOSH", "NORDVPN", "SURFSHARK", "AUDIBLE",
    "PLAYSTATION", "XBOX", "NINTENDO", "STRAVA", "DUOLINGO", "OPENAI",
    "ANTHROPIC", "NOTION", "FIGMA", "GITHUB", "LINKEDIN"
  ];

  // Mots qui nomment le document, pas celui qui l'a émis.
  var PAPERWORK = /FACTURE|RECU|TICKET|COMMANDE|DEVIS|CLIENT|FACTURATION|PAIEMENT|LIVRAISON|TOTAL|^DATE|MERCI|DOCUMENT|SEQUENCE|COMPTE|ADRESSE|NUMERO|REFERENCE|DUPLICATA|ORIGINAL|\bPAGE\b/;

  var STORES = DURABLE.concat(GROCERY, KEEPSAKE, PHARMA, CONSUMABLE, OTHER_STORES);

  function signature(text) {
    var up = strip(text);
    for (var i = 0; i < SIGNATURES.length; i++) if (SIGNATURES[i][0].test(up)) return SIGNATURES[i][1];
    return "";
  }

  // Un nom d'enseigne mal lu d'une lettre (« DARIY », « FNAG ») reste reconnu,
  // à condition d'être assez long pour ne pas tout attraper.
  function near(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    var prev = [], cur, i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur = [i];
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length] <= 1;
  }
  function fuzzyStore(header, among) {
    var list = among || STORES;
    var words = strip(header).split(/[^A-Z0-9]+/);
    for (var i = 0; i < list.length; i++) {
      var k = strip(list[i]);
      if (k.length < 5 || /\s/.test(k)) continue;
      for (var j = 0; j < words.length; j++) if (words[j].length >= 4 && near(words[j], k)) return list[i];
    }
    return "";
  }

  // L'enseigne : une marque connue, ce qui la trahit (numéro, site), sinon la
  // première ligne qui ressemble à un nom — ni une adresse, ni une ville, ni
  // la société qui exploite le magasin, ni le nom du client.
  function pickSeller(lines, text) {
    // L'en-tête d'abord : une marque citée plus bas (« écouteurs Samsung »)
    // n'est pas le magasin.
    var head = lines.slice(0, 8).join("\n");
    var known = matchBrand(head, STORES) || signature(text) || fuzzyStore(head);
    if (known) return known.replace(/\s+$/, "");
    var makers = {};
    MAKERS.forEach(function (m) { makers[strip(m)] = 1; });
    known = matchBrand(text, STORES.filter(function (st) { return !makers[strip(st)]; }));
    if (known) return known.replace(/\s+$/, "");
    known = matchBrand(text, SERVICES);
    if (known) return known;
    var up = strip(text), towns = {};
    up.replace(/\b\d{5}\s+([A-Z][A-Z' -]{2,30})/g, function (all, t) { towns[t.trim()] = 1; return all; });
    for (var i = 0; i < Math.min(lines.length, 6); i++) {
      var l = lines[i].replace(/[^A-Za-zÀ-ÿ0-9'’&. -]/g, "").trim()
        .replace(/^(?:[A-Za-z0-9]{1,2}\s+)+(?=[A-Za-zÀ-ÿ]{3})/, "");
      if (l.length < 3 || l.length > 40) continue;
      var u = strip(l);
      if (PAPERWORK.test(u)) continue;
      if (towns[u] || /\b\d{5}\b|^FRANCE$|\b(SARL|SAS|SASU|EURL|SA|SNC)\b|\b(RUE|AVENUE|AV|BD|BOULEVARD|CHEMIN|ROUTE|PLACE|ALLEE|IMPASSE|ZI|ZA|ZAC|ZAE|CENTRE COMMERCIAL|CC)\b|^(M|MR|MME|MLLE|MONSIEUR|MADAME)\s|\d{2}\s?\d{2}\s?\d{2}\s?\d{2}/.test(u)) continue;
      var letters = (l.match(/[A-Za-zÀ-ÿ]/g) || []).length;
      if (letters / l.length > 0.6) return l;
    }
    return "";
  }

  // Le nom de la formule, quand la facture l'écrit entre parenthèses :
  // « iCloud+ avec 200 Go (Mensuel) ».
  function pickPlan(lines) {
    for (var i = 0; i < lines.length; i++) {
      var m = /^(.{3,48}?)\s*\((mensuel|annuel|monthly|yearly)\)\s*$/i.exec(lines[i].trim());
      if (m) return m[1].trim();
    }
    return "";
  }

  // Le libellé, débarrassé des codes-barres, de la quantité et du fabricant
  // répété derrière une barre oblique.
  function cleanLabel(raw, ceiling) {
    var label = raw
      // Un montant ôté, mais pas le bout de référence qui lui était collé.
      .replace(AMOUNT, function (all, g1, g2, at, str) {
        var before = at > 0 ? str.charAt(at - 1) : "";
        var cut = g1.search(/\s/);
        var glued = cut !== -1 && /[A-Za-zÀ-ÿ0-9-]/.test(before);
        // Les chiffres du modèle reviennent au nom ; ceux d'une colonne de
        // quantité non (1, ou quantité × prix écrit sur la ligne ou au total).
        var f = ceiling ? fitPrice(glued ? g1.slice(cut + 1) : g1, g2, ceiling) : null;
        var n = f ? f.cut.join(" ") : "";
        if (n && f.cut.length === 1 && (n === "1" || pricesUnder(str, ceiling).concat(ceiling).some(function (v) { return Math.abs(v - n * f.price) < 0.02; }))) n = "";
        return (glued ? g1.slice(0, cut) : "") + " " + n + " ";
      })
      // La monnaie seulement : « Téléviseur » et « Aspirateur » finissent aussi par « eur ».
      .replace(/€/g, " ")
      .replace(/(^|[^A-Za-zÀ-ÿ])EUR(?![A-Za-zÀ-ÿ])/gi, "$1 ")
      .replace(/\b\d{6,}\b/g, " ")
      .replace(/\b\d{1,3}\s*\|\s*(?=[A-Za-zÀ-ÿ])/g, " ")
      .replace(/^\s*\d{1,3}\s*[xX*]\s*/, "")
      .replace(/\(\d\)/g, " ")
      .replace(/[^\wÀ-ÿ'’&.\/ -]/g, " ")
      .replace(/\s{2,}/g, " ")
      .replace(/^(?:\d{1,3}\s+)?[-–.\s]+/, "")
      .replace(/^\d{1,3}\s+(?=[A-Za-zÀ-ÿ])/, "")
      .replace(/\s+[A-E]$/, "")
      .replace(/[\s-]+$/, "")
      .trim();
    // « Console Sony PS5 Edition Standard / Sony / Sony Computer »
    var cut = label.indexOf(" / ");
    if (cut >= 8) label = label.slice(0, cut).trim();
    return label.slice(0, 60);
  }

  // L'article : la ligne de prix la plus chère, taxes et frais annexes exclus.
  function articleCandidates(lines, total) {
    var cands = [];
    // Après une remise, l'article peut coûter plus que le net payé : le
    // plafond est le plus gros total écrit, avant remise.
    var ceiling = total;
    lines.forEach(function (l) {
      var u = strip(l);
      if (/TOTAL/.test(u) && !HT_MARK.test(u)) amountsIn(l).forEach(function (v) { if (v > ceiling) ceiling = v; });
    });
    lines.forEach(function (raw, idx) {
      var up = strip(raw);
      if (/TOTAL|TVA|PAYER|CARTE|\bCB\b|CB |ESPECE|RENDU|MONNAIE|REMISE|TICKET|MERCI|CAISSE|SIRET|\bTEL\b|TEL |FACTURE|DATE|HEURE|CLIENT|FIDELITE|FIDÉLITÉ|NB ARTICLE|ARTICLES|\bPOINTS?\b|AVANTAGE|CAGNOTTE|COUPON|\bBON\b|SOLDE|\bVISA\b|MASTERCARD|SANS CONTACT|PAIEMENT|REGLEMENT|ECONOMIE|CAPITAL|\bRCS\b|\bNAF\b|\bTAUX\b/.test(up)) return;
      if (NOT_ARTICLE.test(up)) return;
      var amts = pricesUnder(raw, ceiling);
      // Entre le prix unitaire HT, le prix unitaire TTC et le montant HT d'une
      // même ligne de facture, le plus élevé est le TTC : c'est le prix payé.
      // Une colonne de quantité collée au prix (« 1 374,99 ») gonfle le
      // montant, un numéro de modèle aussi : fitPrice les a retirés.
      if (!amts.length) return;
      var price = Math.max.apply(null, amts);
      if (price <= 0) return;
      var label = cleanLabel(raw, ceiling);
      var letters = (label.match(/[A-Za-zÀ-ÿ]/g) || []).length;
      // Ticket de caisse en colonnes : le nom de l'article est écrit au-dessus,
      // sur une ou deux lignes, et les prix sur la ligne du code.
      if (letters < 4) {
        var above = [];
        for (var k = idx - 1; k >= Math.max(0, idx - 2); k--) {
          var prev = lines[k], pu = strip(prev);
          if (amountsIn(prev).length) break;
          if (/\d{1,2}\s*[\/.-]\s*\d{1,2}\s*[\/.-]\s*\d{2,4}|\b\d{5}\b/.test(prev)) break;
          if (/DESIGNATION|\bQTE\b|\bCODE\b|LIBRE ?SERVICE|^VENTE$|TOTAL|TVA|TICKET|CAISSE|GARANTIE|DONT /.test(pu)) break;
          var pl = cleanLabel(prev);
          if (!pl) continue;
          above.unshift(pl);
        }
        if (above.length) label = above.join(" ").replace(/\s{2,}/g, " ").slice(0, 60);
        letters = (label.match(/[A-Za-zÀ-ÿ]/g) || []).length;
      }
      if (letters < 4 || label.length < 4) return;
      cands.push({ label: label, price: price, idx: idx });
    });
    cands.sort(function (a, b) { return b.price - a.price; });
    // Une même ligne répétée (quantité 2, ou la ligne reprise en récapitulatif)
    // ne fait qu'un article.
    var seen = {};
    return cands.filter(function (c) {
      var k = c.label.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 24);
      if (seen[k]) return false;
      seen[k] = 1;
      return true;
    });
  }

  function pickArticle(lines, total) {
    var cands = articleCandidates(lines, total);
    return cands.length ? cands[0] : null;
  }

  // Les tournures qui disent qu'il n'y aura pas de prochaine échéance.
  var STOPS = /NE SE RENOUVELLE|NE SE RENOUVELLERA|SANS RENOUVELLEMENT|NON RENOUVELABLE|NE SERA PAS RENOUVELE|NE SERA PAS RECONDUIT|SANS RECONDUCTION|DERNIERE ECHEANCE|DERNIER PRELEVEMENT|ABONNEMENT RESILIE|RESILIATION CONFIRMEE|ABONNEMENT ANNULE/;

  function paoFrom(text) {
    var m = /(?:^|[^\d])(\d{1,2})\s*M(?![A-Za-z])/.exec(text);
    if (!m) return "";
    var v = +m[1];
    return [3, 6, 9, 12, 18, 24, 36].indexOf(v) !== -1 ? String(v) : "";
  }

  // Des modèles si connus que la marque n'est pas écrite.
  var MODELS = [
    [/\bIPHONE|\bIPAD|MACBOOK|\bIMAC\b|AIRPODS|APPLE WATCH|\bAIRTAG|HOMEPOD/, "Apple"],
    [/\bGALAXY\b/, "Samsung"], [/\bPIXEL\b/, "Google"], [/PLAYSTATION|\bPS5\b|\bPS4\b|DUALSENSE/, "Sony"],
    [/NINTENDO|\bSWITCH 2\b|SWITCH OLED|\bJOY.CON/, "Nintendo"], [/\bXBOX\b|\bSURFACE\b/, "Microsoft"],
    [/\bKINDLE\b|\bECHO DOT\b|FIRE TV/, "Amazon"], [/THERMOMIX/, "Vorwerk"], [/\bREDMI\b/, "Xiaomi"]
  ];
  function makerOf(label) {
    var up = " " + strip(label).replace(/[^A-Z0-9+&' -]/g, " ").replace(/\s+/g, " ") + " ";
    for (var i = 0; i < MAKERS.length; i++) {
      if (up.indexOf(" " + strip(MAKERS[i]) + " ") !== -1) return MAKERS[i];
    }
    for (var j = 0; j < MODELS.length; j++) if (MODELS[j][0].test(up)) return MODELS[j][1];
    return "";
  }

  /* Toutes les garanties qu'un ticket peut écrire, et leur durée en mois :
   *   « Garantie : 24 mois », « GARANTIE 2 ANS », « Gtie 2A », « GAR. 3 ANS »,
   *   « garantie constructeur 1 an », « garantie légale de conformité : 2 ans »,
   *   « extension de garantie 3 ans », « garantie +3 ans », « 5 ans de garantie »,
   *   « garantie pièces et main d'œuvre 2 ans », « garantie casse 2 ans »,
   *   « garantie à vie ».
   * Sur un même ticket, on garde la plus longue : c'est jusque-là qu'on est
   * couvert (une extension s'ajoute à la garantie légale). « Vices cachés »
   * et « retour sous 30 jours » ne sont pas des durées de garantie. */
  var NUMBERS = { UN: 1, UNE: 1, DEUX: 2, TROIS: 3, QUATRE: 4, CINQ: 5, SIX: 6, SEPT: 7, DIX: 10, DOUZE: 12, QUINZE: 15, VINGT: 20, TRENTE: 30 };
  var G = "(?:^|[^A-Z])(?:GARANTIES|GARANTIE|GARANTI|GARANT1E|GARANTLE|GTIE|GAR\\.|GAR(?= ))(?![A-Z])";
  var N = "(\\d{1,3}|UN|UNE|DEUX|TROIS|QUATRE|CINQ|SIX|SEPT|DIX|DOUZE|QUINZE|VINGT|TRENTE)";
  var U = "(ANS?|ANNEES?|MOIS|A|M)(?![A-Z])";
  var W_AFTER = new RegExp(G + "([^\\n\\d]{0,40}?)(\\+\\s*)?" + N + "\\s*" + U, "g");
  var W_BEFORE = new RegExp("(\\+\\s*)?" + N + "\\s*" + U + "\\s*(SUPPLEMENTAIRES?\\s*)?(?:DE\\s+)?" + G, "g");
  var W_LIFE = new RegExp(G + "\\s*(?:A\\s*VIE|LIFETIME)");

  function toMonths(n, unit) {
    var v = /^\d+$/.test(n) ? +n : (NUMBERS[n] || 0);
    if (!v) return 0;
    var months = /^A|^ANN/.test(unit) ? v * 12 : v;
    return months >= 1 && months <= 360 ? months : 0;
  }
  function warrantyInfo(text) {
    var up = strip(text), best = 0, kinds = [], m;
    function take(months, ctx, plus) {
      if (!months) return;
      if (/VICE|CACHE|RETOUR|ECHANGE SOUS|SATISFAIT|REMBOURSE|PRESOMPTION/.test(ctx)) return;
      if (plus || /SUPPLEMENTAIRE/.test(ctx)) months += 24;
      if (/EXTENSION|CONTRAT|\+|SERENITE|PREMIUM|PROTECT|DARTY MAX|ASSURANCE/.test(ctx) && kinds.indexOf("extension") === -1) kinds.push("extension");
      else if (/CONSTRUCTEUR|FABRICANT|MARQUE/.test(ctx) && kinds.indexOf("constructeur") === -1) kinds.push("constructeur");
      else if (/LEGALE|CONFORMITE/.test(ctx) && kinds.indexOf("légale") === -1) kinds.push("légale");
      if (months > best) best = months;
    }
    W_AFTER.lastIndex = 0;
    while ((m = W_AFTER.exec(up))) {
      take(toMonths(m[3], m[4]), up.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30), !!m[2] || /SUPPLEMENTAIRE/.test(m[1]));
    }
    W_BEFORE.lastIndex = 0;
    while ((m = W_BEFORE.exec(up))) {
      take(toMonths(m[2], m[3]), up.slice(Math.max(0, m.index - 30), m.index + m[0].length + 20), !!m[1] || !!m[4]);
    }
    if (W_LIFE.test(up)) { best = Math.max(best, 120); kinds.push("à vie"); }
    return { months: best ? String(best) : "", kinds: kinds };
  }
  function statedWarranty(text) { return warrantyInfo(text).months; }
  function warrantyFrom(text) { return warrantyInfo(text).months; }

  /* ------------------------------------------------- lecture structurée
   *
   * Un ticket devient un objet : type, enseigne, date, total, taxes, articles.
   * Les calculs du ticket servent de preuve : un total répété, égal à la somme
   * des lignes, ou qui retombe sur sa TVA, est sûr. Sans preuve, le champ est
   * signalé, et un champ illisible reste vide. Rien n'est ajusté pour faire
   * tomber le compte juste. */

  function cleanLines(text) {
    return String(text || "").split(/\r?\n/).map(function (l) {
      return l.replace(/\s{2,}/g, " ").trim()
        .replace(/\bO(?=\s?[.,]\s?[O0-9]{2}(?![A-Za-z]{4}))/g, "0")
        .replace(/([.,]\s?)([O0-9]{2})(?=\s|€|-|$|CHF|EUR)/g, function (a, p, d) { return p + d.replace(/O/g, "0"); })
        .replace(/(\d)\s?([.,])\s(\d{2})(?!\d)/g, "$1$2$3")
        .replace(/(\d)\s([.,]\d{2})(?!\d)/g, "$1$2")
        .replace(/(\d+)€(\d{2})(?!\d)/g, "$1,$2 €");
    }).filter(function (l) { return /[A-Za-zÀ-ÿ0-9]/.test(l); });
  }

  // Tous les montants d'une ligne, avec leur signe et leur place.
  function nums(line) {
    var re = /(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)[.,](\d{2})(?!\d)(?![.,\/:]\d)(?!\s?%)/g, out = [], m;
    while ((m = re.exec(line))) {
      var before = line.charAt(m.index - 1), whole = m[1], at = m.index;
      if (/[.,:\/]/.test(before)) continue;
      var cut = whole.search(/\s/);
      if (cut !== -1 && /[A-Za-z0-9-]/.test(before)) { whole = whole.slice(cut + 1); at += cut + 1; }
      var v = parseFloat(whole.replace(/\s/g, "") + "." + m[2]), end = m.index + m[0].length;
      if (!isFinite(v) || v > 99999) continue;
      var neg = /-\s?$/.test(line.slice(0, at)) && !/[A-Za-z0-9]-\s?$/.test(line.slice(0, at)) || /^\s?-(?!\d)/.test(line.slice(end));
      out.push({ v: v, neg: neg, at: at, end: end });
    }
    return out;
  }
  function same(a, b, tol) { return Math.abs(a - b) <= (tol || 0.011); }
  function cents(n) { return Math.round(n * 100) / 100; }

  // Mois de quelques pays voisins, en plus du français.
  var MONTHS_X = { january: 1, feb: 2, february: 2, march: 3, mar: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sept: 9, september: 9, october: 10, november: 11, dec: 12, december: 12,
    enero: 1, ene: 1, febrero: 2, marzo: 3, abril: 4, abr: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, ago: 8, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12, dic: 12,
    januar: 1, februar: 2, marz: 3, mai: 5, juni: 6, juli: 7, oktober: 10, okt: 10, dezember: 12, dez: 12, gennaio: 1, gen: 1, febbraio: 2, aprile: 4, maggio: 5, mag: 5, giugno: 6, giu: 6, luglio: 7, lug: 7, settembre: 9, set: 9, ottobre: 10, ott: 10, dicembre: 12 };

  // Dates du ticket, avec ou sans heure collée.
  function datesOf(lines) {
    var out = [];
    lines.forEach(function (l, i) {
      var seen = [], m, y;
      function add(yy, mm, dd, raw, cut) {
        yy = +yy; if (yy < 100) yy += 2000;
        if (plausible(yy, +mm, +dd, false)) seen.push({ date: iso(yy, +mm, +dd), raw: raw, line: i, two: +mm <= 12 && +dd <= 12 && +mm !== +dd, cut: !!cut });
      }
      var re = /(?:^|[^\d.,\/-]|[A-Za-z][.,])(\d{1,2})\s?([\/.-])\s?(\d{1,2})\s?\2\s?(20\d{2}|\d{2})(?![\d])/g;
      while ((m = re.exec(l))) add(m[4], m[3], m[1], m[0].trim(), m[1].length === 1 && m[3].charAt(0) === "0");
      re = /(?:^|[^\d])(20\d{2})[-\/.](\d{2})[-\/.](\d{2})(?!\d)/g;
      while ((m = re.exec(l))) add(m[1], m[2], m[3], m[0].trim());
      re = /(\d{1,2})(?:er|st|nd|rd|th)?[ .-]{0,2}([A-Za-zÀ-ÿ]{3,10})[ .'’°-]{0,3}(20\d{2}|\d{2})(?!\d)/g;
      while ((m = re.exec(l))) {
        var k = strip(m[2]).toLowerCase(), mo = MONTHS[k] || MONTHS_X[k];
        if (mo) add(m[3], mo, m[1], m[0].trim());
      }
      re = /(?:^|\D)(\d{2})(\d{2})(20\d{2})([01]\d|2[0-3])[0-5]\d[0-5]\d(?!\d)/g;
      while ((m = re.exec(l))) add(m[3], m[2], m[1], m[0].trim());
      var time = /(?:^|\D)([01]?\d|2[0-3])\s?[:hH]\s?[0-5]\d/.test(l) || /\bA\s\d{2}[-:]\d{2}[-:]\d{2}/.test(l);
      seen.forEach(function (d) {
        d.score = (time ? 3 : 0) + (/DATE|FECHA|DATUM|DATA|\bLE\b|FACTURE|VENTE|TICKET/.test(strip(l)) ? 2 : 0);
        d.time = time;
        out.push(d);
      });
    });
    return out;
  }
  function dateOf(lines) {
    var all = datesOf(lines), by = {}, best = null;
    all.forEach(function (d) {
      var k = by[d.date] || (by[d.date] = { date: d.date, raw: d.raw, score: 0, n: 0, time: false, two: d.two, cut: true });
      k.score += d.score + 1; k.n++; k.time = k.time || d.time; k.cut = k.cut && d.cut;
    });
    var list = Object.keys(by).map(function (k) { return by[k]; });
    list.forEach(function (d) {
      if (!best || d.score > best.score) best = d;
    });
    // Entrée puis sortie, commande puis paiement : on paie à la fin.
    list.forEach(function (d) {
      if (best && d.time && best.time && d.date > best.date && (new Date(d.date) - new Date(best.date)) / 864e5 <= 31) best = d;
    });
    return { best: best, others: list.filter(function (d) { return d !== best; }) };
  }

  /* Pays et devise, d'après ce qui est imprimé. */
  function placeOf(up) {
    var c = null, m, best = 0;
    function count(re) { return (up.match(re) || []).length; }
    var hints = {
      CH: 2 * count(/\bCHE-?\s?\d/g) + count(/CHF(?![A-Z])/g),
      FR: count(/SIRET|\bNAF\b|\bAPE\b|\bFR\s?\d{2}\s?\d{9}\b|\bRCS\b|\bTVA\b|T\.V\.A|TICKET CLIENT|SANS CONTACT|CARTE BANCAIRE|\bFRANCE\b|\bFRF\b|(?:^|\D)0[1-9](?:[ .,-]?\d{2}){4}(?!\d)|\b\d{5} [A-Z]{4,}/g),
      ES: 2 * count(/FECHA|IMPORTE|LITROS|GRACIAS|TARJETA|\bVENTA\b/g),
      IT: 2 * count(/SCONTRINO|DOCUMENTO COMMERCIALE|PARTITA IVA|GRAZIE/g),
      DE: 2 * count(/STEUERNUMMER|SUMME|VIELEN DANK|\bUST-?ID/g),
      GB: 2 * count(/\bVAT\s?(?:NO|REG)|\bGBP\b/g)
    };
    Object.keys(hints).forEach(function (k) { if (hints[k] > best) { best = hints[k]; c = k; } });
    var money = { CHF: count(/CHF(?![A-Z])/g), EUR: count(/€|EUR(?:OS?)?(?![A-Z])/g), GBP: count(/£|\bGBP\b/g), USD: count(/\bUSD\b|US\$/g) }, cur = null;
    best = 0;
    // Un « € » mal imprimé se lit parfois « £ » : l'euro l'emporte.
    if (money.EUR) money.GBP = 0;
    Object.keys(money).forEach(function (k) { if (money[k] > best) { best = money[k]; cur = k; } });
    if (!cur && /^(?:FR|ES|IT|DE)$/.test(c || "")) cur = "EUR";
    m = /1[.,]00\s?([A-Z]{3})\s?=\s?(\d+[.,]\d{2,6})\s?([A-Z]{3})/.exec(up);
    var rate = m ? { from: m[1], to: m[3], r: parseFloat(m[2].replace(",", ".")) } : null;
    if (rate) cur = rate.from;
    return { country: c, currency: cur, rate: rate };
  }

  var K5 = /NET A PAYER|TOTAL A PAYER|(?:^|[^A-Z])A PAYER|TOTAL TTC|MONTANT TTC|AMOUNT DUE|ZU ZAHLEN|MONTANT REEL/;
  var K4 = /TOTAL ?\(? ?EUR|TOTAL GENERAL|TOTAL VENT|TOTAL TICKET|TOTAL FACTURE|TOTAL CLIENT|TOTAL COMMANDE/;
  var K3 = /(?:^|[^A-Z\/])(?:T[O0]TA[LI]\]?|SUMME|TOTALE|IMPORTE)(?![A-Z])/;
  var K2 = /LOCAL CURRENCY|S\/TOTAL|SOUS.TOTAL|SUBTOTAL|CARTE BANC|CARTE BLEUE|CARTE CREDIT|\bCB\b|\bVISA\b|MASTERCARD|\bEMV\b|\bMONTANT\b|PAYMENT|PAIEMENT|REGLEMENT|\bCREDIT\b|DEBIT|TARJETA|ESPECES|\bCHEQUE\b/;
  var KNO = /\bREMISE|RESISE|\bRENISE|FIDELITE|CAGNOTTE|POINTS?\b|ECONOMI|RENDU|MONNAIE|CHANGE DUE|\bHT\b|H\.T|HORS TAXE|NET TOTAL|TOTAL TVA|ARTICLES?\b|SOLDE|\bDONT\b|CAPITAL SOCIAL|AU CAPITAL|INDEMNITE|PENALITE/;

  // La taxe : un taux imprimé, et un montant du ticket qui lui correspond.
  function taxOf(lines, total) {
    var rates = {}, amounts = [], best = null, hasTax = false;
    lines.forEach(function (l) {
      var u = strip(l), re = /(\d{1,2}(?:[.,]\d{1,2})?)\s?%/g, m;
      if (/\bT\.?V\.?A\b|\bTUA\b|\bVAT\b|\bMWST\b|\bIVA\b|TAUX|\bTAX/.test(u)) hasTax = true;
      while ((m = re.exec(l))) { var r = parseFloat(m[1].replace(",", ".")); if (r > 0 && r < 30) rates[r] = 1; }
      if (nums(l).length >= 3 && (m = /(?:^|[^\d.,])(20|10|5|2)[.,](00|50|10)(?!\d)/.exec(u))) rates[parseFloat(m[1] + "." + m[2])] = 1;
      nums(l).forEach(function (n) { amounts.push(n.v); });
    });
    var T = Math.abs(total || 0);
    if (!T || !hasTax) return { has: hasTax, tax: null, seen: Object.keys(rates).length > 0 };
    Object.keys(rates).forEach(function (r) {
      var tax = T - T / (1 + r / 100), net = T - tax;
      var a = amounts.filter(function (v) { return same(v, tax, 0.016); })[0], b = amounts.filter(function (v) { return same(v, net, 0.016); })[0];
      if (a != null && (!best || (b != null && best.base == null))) best = { rate: +r, tax: a, base: b == null ? null : b, gross: T };
    });
    return { has: true, tax: best, seen: true };
  }

  /* Les articles : du haut du ticket jusqu'au premier total. Une ligne qui se
   * termine par un prix ferme un article ; le texte sans prix juste au-dessus
   * est son nom. Remises et éco-participation se rattachent à l'article. */
  var STOPLINE = /^\W*(?:OTAL|S\/TOTAL|SOUS.?TOTAL|SUBTOTAL|NET TOTAL|NET A PAYER|T[O0]TA[LI]\b|TL\b|TOTAL|MONTANT|CARTE B|TVA|TOTAL HT|SOUS )/;
  var SKIP = /\bTEL\b|\bTRANS\b|SIRET|\bNAF\b|\bCAISSE\b|\bVENDEUR\b|MAGASIN|CARTE|\bAVENUE\b|\bRUE\b|\bPLACE\b|\bPASSAGE\b|OUVERT|DIMANCHE|\bCHK\b|BONJOUR|BIENVENUE|WWW|HTTP|@|DESCRIPTION|DESIGNATION|QUANTITE|REFERENCE|\bPRIX\b|IMMEDIATE|RETOUR ARTICLE|\b\d{5} [A-Z]{3}|\bVENTE$|DOCUMENT ORIGINAL|\bREF\/|€\/|POIDS TOTAL|TICKET|\bEUR$|CURRENCY|\bAMOUNT|MARK-?UP|\bRATE\b|VARIABLE VAT|\bCHF$/;
  function itemsOf(lines, neg) {
    var out = [], pend = [], last = null, done = false;
    lines.forEach(function (l, i) {
      if (done) return;
      var u = strip(l), a = nums(l), p = a[a.length - 1];
      // « HP 15 599,00 » : 15 599 ou 599 ? Le reste du ticket tranche.
      var sp = p ? l.slice(p.at, p.end).search(/\s\S*$/) : -1;
      if (sp !== -1) {
        var less = parseFloat(l.slice(p.at + sp, p.end).trim().replace(",", ".")), others = [];
        lines.forEach(function (o, j) { if (j !== i) nums(o).forEach(function (n) { others.push(n.v); }); });
        if (others.some(function (v) { return same(v, less); }) && !others.some(function (v) { return same(v, p.v); })) { p = { v: less, neg: p.neg, at: p.at + sp + 1, end: p.end }; a[a.length - 1] = p; }
      }
      if (out.length && STOPLINE.test(u)) { done = true; return; }
      if (STOPLINE.test(u)) { pend = []; return; }
      if (a.length && /\bVAT\b|\bMWST\b|\bT\.?V\.?A\b|\d\s?%/.test(u)) { if (out.length) done = true; pend = []; return; }
      var tail = p ? l.slice(p.end).replace(/€|EUR|CHF|\(\d\)/g, "").trim() : "";
      var atEnd = p && /^[-|)\]]?\s?(?:[A-Z]?\d?|a\)?|[€ÇEËÉ<]{0,2}\W{0,2})$/.test(tail.replace(/^-\s?/, ""));
      if (/RE[MNS]I[SE]E|\bPROMO|REDUCTION|RABAIS|FID.{0,4}LITE|DISCOUNT/.test(u)) { if (last && a.length && p.v < last.line_total) last.discount = cents(last.discount + p.v); pend = []; return; }
      if (/[ÉE]CO.{0,3}PART|\bD3E\b|\bDEEE\b|^\W*PART\b/.test(u)) { if (last && a.length) { last.eco_fee = p.v; last.eco_fee_mode = /DONT|^\W*PART\b/.test(u) ? "incluse" : "ajoutee"; } pend = []; return; }
      if (datesOf([l]).length || /^\W*\d{2}[:.]\d{2}/.test(u)) { pend = []; return; }
      if (SKIP.test(u) && !atEnd) { pend = []; return; }
      if (!atEnd || p.v <= 0) {
        if (a.length === 0 && /[A-Za-zÀ-ÿ]{3}/.test(l)) { pend.push(l); if (pend.length > 2) pend.shift(); }
        return;
      }
      if (SKIP.test(u) && /\bTEL\b|SIRET|CAPITAL/.test(u)) return;
      var before = l.slice(0, a[0].at).replace(/\b\d{6,}\b/g, " ").replace(/^\W*\d{1,3}\s?[xX*]?\s(?=\S)/, " ");
      var own = (before.match(/[A-Za-zÀ-ÿ]{3,}/g) || []).join("").length >= 4;
      var name = own && !/^\W*[A-Z]?\s?\d{5,}/.test(l) ? before : pend.join(" ") + (own ? " " + before : "");
      name = cleanLabel(name.replace(/^\W*\d{1,2}\s(?=[A-Za-z])/, ""));
      var q = 1, m = /(\d{1,3})\s?[xX*]\s/.exec(l), unit = a.length > 1 ? a[a.length - 2].v : p.v;
      if (m && a.length > 1 && same(+m[1] * unit, p.v, 0.02)) q = +m[1];
      last = { label_raw: l, label_clean: name || "Article", named: !!name, ean: null, quantity: neg ? -q : q, unit: "piece", unit_price: q > 1 ? unit : p.v, line_total: neg ? -p.v : p.v, discount: 0, eco_fee: null, eco_fee_mode: null, warranty_candidate: false };
      out.push(last); pend = [];
    });
    return out;
  }
  function sumOf(items) {
    return cents(items.reduce(function (s, x) { return s + x.line_total - x.discount + (x.eco_fee_mode === "ajoutee" ? x.eco_fee || 0 : 0); }, 0));
  }

  // Le total : la valeur que le plus de lignes confirment.
  function totalOf(lines, place, items) {
    var by = {};
    function vote(v, w, i, why) {
      if (!(v > 0)) return;
      var k = v.toFixed(2), b = by[k] || (by[k] = { v: v, score: 0, lines: {}, n: 0, strong: false });
      if (b.lines[i]) return;
      b.lines[i] = why; b.n++; b.score += w;
      if (w >= 3) b.strong = true;
    }
    lines.forEach(function (l, i) {
      var u = strip(l), a = nums(l), w = K5.test(u) ? 5 : K4.test(u) ? 4 : K3.test(u) ? 3 : K2.test(u) ? 2 : 0;
      if (!w) return;
      if (KNO.test(u) && !K5.test(u)) return;
      if (/^\W*TOTAL (?!GEN|CLIENT|TICKET|FACT|COMM|TTC|TARJ|VENT|EUR|CHF|NET|CB|CARTE|A PAY|HT)[A-Z]{4,}/.test(u)) return;
      if (!a.length) {
        var whole = /(?:MONTANT|TOTAL|PAYER|TTC)\W{0,4}(\d{1,5})\s?(?:€|EUROS?\b|CHF\b)/.exec(u);
        if (whole) { vote(+whole[1], w, i, u); return; }
        for (var j = i + 1; j <= i + 2 && j < lines.length; j++) { var b = nums(lines[j]); if (b.length) { if (!KNO.test(strip(lines[j])) && !/[A-Z]{4,}/.test(strip(lines[j]).replace(/EUROS?|CHF/g, ""))) vote(b[b.length - 1].v, w, j, u); break; } }
        return;
      }
      var from = u.search(K5.test(u) ? K5 : K4.test(u) ? K4 : K3.test(u) ? K3 : K2), after = a.filter(function (n) { return n.at >= from; });
      if (!after.length) return;
      // « TOTAL 26,66 133,33 159,99 » : taxe, hors taxe, TTC.
      var pick = after.length > 1 ? Math.max.apply(null, after.map(function (n) { return n.v; })) : after[0].v;
      vote(pick, w, i, u);
    });
    // Un montant avec sa devise, seul sur sa ligne.
    lines.forEach(function (l, i) {
      var m = /^\W*(?:€|EUR|CHF|£)\s?(\d+[.,]\d{2})(?!\d)|^\W*(\d+[.,]\d{2})\s?(?:€|EUR|CHF)\W*$/.exec(l);
      if (m) vote(parseFloat((m[1] || m[2]).replace(",", ".")), 1.5, i, "devise");
    });
    var list = Object.keys(by).map(function (k) { return by[k]; });
    var sum = items.length ? Math.abs(sumOf(items)) : 0;
    list.forEach(function (c) {
      c.tax = taxOf(lines, c.v).tax;
      if (c.tax && c.tax.base != null) { c.score += 4; c.proof = "taxe"; } else if (c.tax) { c.score += 2; c.proof = c.proof || "taxe"; }
      if (sum && same(c.v, sum, 0.021)) { c.score += 4; c.proof = "somme"; }
      if (c.n >= 2) c.proof = c.proof || "répété";
    });
    list.sort(function (a, b) { return b.score - a.score || b.v - a.v; });
    var best = list[0] || null, paid = null;
    if (place.rate && list.length) {
      var amounts = [];
      lines.forEach(function (l) { if (!/=/.test(l)) nums(l).forEach(function (n) { amounts.push(n.v); }); });
      amounts.forEach(function (x) { amounts.forEach(function (y) { if (!paid && x !== y && same(x * place.rate.r, y, y * 0.002 + 0.01)) { paid = y; best = { v: x, proof: "change", score: 9, n: 2 }; } }); });
      if (!paid) best = Object.assign({}, best, { proof: null, n: 1 });
    }
    return { best: best, paid: paid, list: list };
  }

  function kindOf(lines, up, items) {
    if (/ACHATS? OCCASION|\bRACHAT\b|NOUS VOUS ACHETONS|REPRISE OCCASION/.test(up)) return "rachat";
    if (/AVOIR EMIS|TICKET (?:D.)?AVOIR|BON D.AVOIR|TICKET DE RETOUR|RETOUR ARTICLE|FACTURE D.AVOIR/.test(up)) return "avoir";
    var card = /(?:CARTE BANCAIRE|SANS CONTACT|MASTERCARD|\bVISA\b|\bAID\b|COMPTANT)[\s\S]*(?:TICKET CLIENT|A CONSERVER|KEEP THIS RECEIPT|\bDEBIT\b)|RECU DU CLIENT/.test(up);
    if (card && !/\bTVA\b|T\.V\.A|CARBURANT|LITROS|NET A PAYER|FACTURE|(?:^|\n)\W*(?:SOUS.?)?TOTAL|ARTICLE/.test(up)) return "ticket_cb";
    if (/(?:^|\n)[^\n]{0,24}FACTURE\s?(?:N|\d|:|\n|[A-Z]?\d|[A-Z]{2,5} NOMBRE)/.test(up.slice(0, 900))) return "facture";
    return "ticket";
  }

  /* L'enseigne. Une marque connue en tête de ticket est sûre ; un nom déduit
   * de la mise en page devra être confirmé par une seconde lecture. */
  var ADDRESS = /\b\d{5}\b|\b(?:RUE|AVENUE|BD|BOULEVARD|CHEMIN|ROUTE|RTE|PLACE|ALLEE|IMPASSE|PASSAGE|QUAI|ZAC|ZI|CEDEX)\b|\bTEL\b|(?:^|\D)0\d(?:[ .,-]?\d{2}){4}(?!\d)/;
  function sellerOf(lines, joined, kind) {
    function shopText(list) {
      return list.filter(function (l) { return !ADDRESS.test(strip(l)); }).join("\n").replace(/(^|[^A-Za-zÀ-ÿ])(?:st|ste|saint|sainte)[ -]+[A-Za-zÀ-ÿ]+/gi, "$1 ");
    }
    var head = shopText(lines.slice(0, 10)), shops = STORES.filter(function (s) { return !TRADES.test(strip(s)); });
    var known = matchBrand(head, shops) || splitBrand(head, shops) || signature(joined) || fuzzyStore(head, shops);
    if (known) return { name: known.trim(), known: true };
    var i, l, u, towns = {};
    strip(joined).replace(/\b\d{4,5}\s+([A-Z]{3,})/g, function (all, t) { towns[t] = 1; return all; });
    // Reçu de carte français : le commerçant est imprimé juste sous la date.
    if (/CARTE BANCAIRE|COMPTANT|SANS CONTACT/.test(strip(joined))) for (i = 0; i < lines.length - 1; i++) {
      if (/^\W*LE\W/.test(strip(lines[i])) && datesOf([lines[i]]).length) {
        l = lines[i + 1].replace(/\s\S{1,2}$/, "").trim(); u = strip(l);
        if (/[A-Z]{4}/.test(u) && !/\d{4}/.test(u)) { known = matchBrand(l, shops); return { name: known || l, known: !!known }; }
      }
    }
    known = matchBrand(shopText(lines), shops.filter(function (s) { return !MAKER_KEYS[strip(s)]; }).concat(SERVICES));
    if (known) return { name: known.trim(), known: true };
    // « ERBE - 9 quai de la Résistance » : le pied de ticket redonne le nom, sans logo.
    for (i = Math.floor(lines.length / 2); i < lines.length; i++) {
      var foot = /^\W*([A-Z][A-Z0-9 &'.]{2,28}?)\s?[-–]\s?\d{1,4}\D{0,6}(?:RUE|QUAI|AVENUE|AV|BD|BOULEVARD|PLACE|CHEMIN|ROUTE|ALLEE|COURS|PASSAGE)\b/.exec(strip(lines[i]));
      if (foot && !PAPERWORK.test(foot[1])) return { name: foot[1].trim(), known: false };
    }
    for (i = 0; i < Math.min(lines.length, 9); i++) {
      l = lines[i].replace(/[^A-Za-zÀ-ÿ0-9'’&. -]/g, " ").replace(/\s{2,}/g, " ").trim(); u = strip(l);
      if (l.length < 4 || l.length > 42 || ADDRESS.test(u) || PAPERWORK.test(u) || nums(lines[i]).length) continue;
      if (/CARTE BANC|SANS CONTACT|SERVICE ACHAT|^A0000|\bPAGE\b|ESPACE DE|VENDEUR|^(?:M|MR|MME)\s/.test(u)) continue;
      if (towns[(u.match(/[A-Z]{3,}/) || [])[0]]) continue;
      var words = u.match(/[A-Z]{3,}/g) || [], letters = (u.match(/[A-Z]/g) || []).length;
      // Du bruit : peu de lettres, ou des syllabes sans voyelle.
      if (letters < 4 || letters / l.replace(/\s/g, "").length < 0.75 || !words.length || !words.some(function (w) { return w.length >= 4 && /[AEIOUY]/.test(w) && /[^AEIOUY]/.test(w); })) continue;
      // « Traiteur asiatique » dit le métier : le nom est sur la ligne d'après.
      var next = (lines[i + 1] || "").replace(/[^A-Za-zÀ-ÿ'’&. -]/g, " ").replace(/\s{2,}/g, " ").trim();
      if (TRADES.test(u) && l.length < 28 && next.length > 3 && !ADDRESS.test(strip(lines[i + 1])) && !PAPERWORK.test(strip(next))) l += " " + next;
      return { name: l, known: false };
    }
    return { name: "", known: false };
  }
  var TRADES = /^(?:BOULANGERIE|PATISSERIE|TABAC|BRASSERIE|RESTAURANT|TRAITEUR|BOUCHERIE|PRIMEUR|CREPERIE|SUSHI|KEBAB|PIZZA|STATION SERVICE|PHARMACIE|PARAPHARMACIE|CYCLES)/;
  // Un logo posé entre deux mots : « GIBERT (dessin) JOSEPH ».
  function splitBrand(head, shops) {
    var h = strip(head);
    for (var i = 0; i < shops.length; i++) {
      var w = strip(shops[i]).split(/\s+/);
      if (w.length !== 2 || w[0].length < 4 || w[1].length < 4) continue;
      var re = new RegExp("(?:^|[^A-Z])" + w[0].replace(/\W/g, ".") + "[\\s\\S]{1,8}" + w[1].replace(/\W/g, ".") + "(?![A-Z])");
      if (re.test(h)) return shops[i];
    }
    return "";
  }
  var MAKER_KEYS = {};
  MAKERS.forEach(function (m) { MAKER_KEYS[strip(m)] = 1; });

  function readTicket(text) {
    var lines = cleanLines(text), joined = lines.join("\n"), up = strip(joined);
    var place = placeOf(up), back = /AVOIR EMIS|TICKET (?:D.)?AVOIR|TICKET DE RETOUR|RETOUR ARTICLE/.test(up);
    var items = itemsOf(lines, back), kind = kindOf(lines, up, items);
    if (kind === "ticket_cb") items = [];
    var tot = totalOf(lines, place, items), T = tot.best ? tot.best.v : null, tax = taxOf(lines, T);
    var sum = Math.abs(sumOf(items));
    var fuel = /CARBURANT|LITROS|SP9[58]|GAZOLE|GASOIL|\bE10\b/.test(up);
    if (fuel && T && !(sum && same(sum, T, 0.021))) items = [{ label_raw: "", label_clean: "Carburant", named: true, ean: null, quantity: 1, unit: "L", unit_price: null, line_total: T, discount: 0, eco_fee: null, eco_fee_mode: null, warranty_candidate: false }];
    var d = dateOf(lines), who = sellerOf(lines, joined, kind), credit = null, m;
    if (kind === "avoir") {
      m = /AVOIR[^\n]{0,12}VALABLE[^\n\d]{0,10}(\d{1,2})\s?(MOIS|ANS?)|VALABLE[^\n\d]{0,10}(\d{1,2})\s?(MOIS|ANS?)/.exec(up);
      var n = m ? +(m[1] || m[3]) * (/^AN/.test(m[2] || m[4]) ? 12 : 1) : null, num = /AVOIR N[O0°]?\s?:?\s?(\d{4,})/.exec(up);
      credit = { number: num ? num[1] : null, amount: T, validity_months: n, expires_on_printed: null };
    }
    var siret = /SIRET\D{0,4}((?:\d\s?){14})(?!\d)/.exec(up), sign = kind === "avoir" ? -1 : 1;
    items.forEach(function (x) {
      var k = strip(x.label_clean);
      x.warranty_candidate = kind !== "avoir" && kind !== "rachat" && !FOOD.test(k) && !/BOISSON|CARBURANT/.test(k) && !!(GOODS.test(k) || makerOf(k) || (who.known && DURABLE.indexOf(who.name) !== -1 && Math.abs(x.line_total) >= 9));
    });
    return {
      document_type: kind,
      merchant: { name: who.name || null, branch: null, address: null, postal_code: null, city: null, country: place.country, registration_id: siret ? siret[1].replace(/\s/g, "") : null, vat_id: null },
      date_raw: d.best ? d.best.raw : null, purchase_date: d.best ? d.best.date : null, time: null, date_cut: !!d.best && d.best.cut,
      date_partial: !!d.best && lines.some(function (l) { return /(?:^|\D)\d{2}\/\d{2}\s+\d{1,2}[:h]\d{2}/.test(l) && !datesOf([l]).length; }), date_ambiguous: !!d.best && d.best.two && !place.country,
      other_dates: d.others.map(function (x) { return { raw: x.raw, date: x.date, role: "autre" }; }),
      currency: place.currency, total_raw: null, total: T == null ? null : sign * T,
      prices_include_tax: !(tax.tax && tax.tax.base != null && sum && same(sum, tax.tax.base, 0.021)), total_excl_tax: tax.tax && tax.tax.base != null ? sign * tax.tax.base : null, total_tax: tax.tax ? sign * tax.tax.tax : null,
      taxes: tax.tax ? [{ rate: tax.tax.rate, base: tax.tax.base == null ? null : sign * tax.tax.base, tax: sign * tax.tax.tax, gross: T == null ? null : sign * T }] : [],
      items: items, global_discount: 0, tip: null, rounding: null,
      paid_currency: tot.paid ? place.rate.to : null, paid_amount: tot.paid, payment_method: null, receipt_number: null,
      credit_note: credit, printed_warranty: null, printed_return_policy: null, handwritten_notes: null, unreadable_fields: [], warnings: [],
      _: { known: who.known, proof: tot.best ? tot.best.proof || null : null, strong: !!(tot.best && tot.best.strong), taxSeen: tax.seen, taxWord: tax.has, words: joined.length }
    };
  }

  /* Plusieurs lectures du même ticket, avec des réglages différents : ce qui
   * se retrouve d'une lecture à l'autre est sûr, le reste est signalé. */
  function tally(reads, pick, weight) {
    var by = {}, n = 0;
    reads.forEach(function (r) {
      var v = pick(r);
      if (v == null || v === "") return;
      n++;
      var b = by[v] || (by[v] = { v: v, n: 0, w: 0 });
      b.n++; b.w += weight ? weight(r) : 1;
    });
    var list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.w - a.w || b.n - a.n; });
    return { best: list[0] || null, list: list, n: n };
  }
  function shopKey(s) { return strip(s).replace(/[^A-Z0-9]/g, ""); }

  function combine(reads) {
    var doubts = {}, settled = false, i;
    var kind = tally(reads, function (r) { return r.document_type; }, function (r) { return r.document_type === "ticket" ? 1 : 1.4; }).best.v;
    var country = tally(reads, function (r) { return r.merchant.country; }).best, cur = tally(reads, function (r) { return r.currency; }).best;

    // Le total.
    var T = tally(reads, function (r) { return r.total; }, function (r) { return r._.proof ? 3 : 1; }), total = T.best ? T.best.v : null;
    var proven = reads.some(function (r) { return r.total === total && r._.proof; });
    if (total == null) doubts.total = "Total illisible sur la photo : écris-le toi-même.";
    else if (T.list.length > 1 && T.list[1].w * 2 > T.best.w) doubts.total = "Deux totaux possibles : " + money2(total) + " ou " + money2(T.list[1].v) + ".";
    else if (!(proven && T.best.n >= 2)) {
      // Rien d'autre sur le ticket ne confirme ce montant : une troisième
      // lecture identique suffit pour s'arrêter, pas pour se taire.
      doubts.total = "Aucun autre chiffre du ticket ne confirme ce total : compare avec la photo.";
      settled = T.list.length === 1 && T.best.n >= 3;
    }

    // La date.
    var D = tally(reads, function (r) { return r.purchase_date; }), date = D.best ? D.best.v : null;
    // Entrée puis sortie de parking : une lecture qui a vu les deux dates tranche pour la dernière.
    if (date) reads.forEach(function (r) {
      if (r.purchase_date > date && (new Date(r.purchase_date) - new Date(date)) / 864e5 <= 31 && r.other_dates.some(function (o) { return o.date === date; })) D.later = r.purchase_date;
    });
    if (D.later) { D.list.sort(function (a, b) { return (b.v === D.later) - (a.v === D.later); }); D.best = D.list[0]; date = D.later; }
    if (D.later && D.best.n < 2) doubts.date = "Deux dates sur le ticket : vérifie que c'est la bonne.";
    else if (!date) doubts.date = "Date illisible sur la photo : écris-la toi-même.";
    else if (!D.later && D.list.length > 1 && D.list[1].n >= D.best.n) doubts.date = "Deux dates possibles sur le ticket : vérifie le jour.";
    else if (reads.every(function (r) { return r.purchase_date !== date || r.date_cut; })) doubts.date = "Le premier chiffre du jour a pu être coupé : vérifie la date.";
    else if (D.best.n < 2) doubts.date = "Date difficile à lire : compare avec le ticket.";
    else if (reads.some(function (r) { return r.purchase_date === date && r.date_ambiguous; }) && !country) doubts.date = "Le jour et le mois peuvent être inversés.";
    else if (!D.later && reads.some(function (r) { return r.date_partial; })) doubts.date = "Une autre date du ticket est illisible : vérifie que c'est la bonne.";
    else if (date > todayISO()) doubts.date = "Cette date est dans le futur.";

    // L'enseigne : une marque connue, sinon un nom lu deux fois de la même façon.
    var S = tally(reads.filter(function (r) { return r._.known; }), function (r) { return r.merchant.name; }), name = null;
    if (S.best) {
      name = S.best.v;
      if (S.list.length > 1 && S.list[1].n >= S.best.n) doubts.seller = "Deux enseignes possibles : " + name + " ou " + S.list[1].v + ".";
      else if (S.best.n < 2) doubts.seller = "Enseigne lue une seule fois : vérifie-la.";
    } else {
      var N = tally(reads, function (r) { return r.merchant.name && shopKey(r.merchant.name); });
      if (N.best && N.best.n >= 2) for (i = 0; i < reads.length && !name; i++) if (reads[i].merchant.name && shopKey(reads[i].merchant.name) === N.best.v) name = reads[i].merchant.name;
      // Une autre lecture a vu presque le même nom, à une lettre près : laquelle a raison ?
      if (name && N.best.n < 4 && N.list.some(function (o) { return o !== N.best && sameLine(o.v, N.best.v); })) doubts.seller = "Une lettre du nom hésite : vérifie-le.";
      if (!name) {
        // Deux lectures presque pareilles : on propose, et on signale.
        for (i = 0; i < reads.length && !name; i++) for (var j = i + 1; j < reads.length && !name; j++) {
          var a = shopKey(reads[i].merchant.name || ""), b = shopKey(reads[j].merchant.name || "");
          if (a && b && sameLine(a, b)) name = reads[i].merchant.name;
        }
        // Un métier seul n'est pas un nom : on garde la lecture la plus longue.
        doubts.seller = name ? "Nom du magasin difficile à lire : vérifie-le." : "Nom du magasin illisible : écris-le toi-même.";
      }
    }

    if (name && !S.best && TRADES.test(strip(name))) {
      reads.forEach(function (r) { var m = r.merchant.name; if (m && m.length > name.length && strip(m).indexOf(strip(name).split(" ")[0]) === 0) name = m; });
      doubts.seller = "Nom du magasin difficile à lire : vérifie-le.";
    }
    // Un seul mot inconnu : c'est peut-être une partie du nom.
    if (name && !S.best && !doubts.seller && !/\s/.test(name.trim())) doubts.seller = "Nom lu en un seul mot : complète-le si besoin.";
    // Les articles : la lecture dont la somme tombe juste, sinon la plus complète.
    var tax = null, base = null;
    reads.forEach(function (r) { if (!tax && r.total === total && r.total_tax != null) { tax = r; } });
    base = tax && tax.total_excl_tax != null ? Math.abs(tax.total_excl_tax) : null;
    function fits(r) { var s = Math.abs(sumOf(r.items)), t = Math.abs(total || 0); return r.items.length && t && (same(s, t, 0.021) || (base && same(s, base, 0.021))) ? 1 : 0; }
    function names(r) { return r.items.filter(function (x) { return x.named; }).length; }
    var most = reads.slice().sort(function (a, b) { return fits(b) - fits(a) || (fits(a) ? names(b) - names(a) || a.items.length - b.items.length : b.items.length - a.items.length); })[0];
    var items = kind === "ticket_cb" ? [] : most.items, ok = !!fits(most);
    if (items.length && !ok && total != null && kind !== "rachat") doubts.articles = "La somme des articles ne tombe pas sur le total : une ligne a pu être mal lue.";

    var main = reads.filter(function (r) { return r.total === total && r.purchase_date === date; })[0] || reads[0];
    var out = Object.assign({}, main, { document_type: kind, merchant: Object.assign({}, main.merchant, { name: name, country: country ? country.v : null }), purchase_date: date, currency: cur ? cur.v : null, total: total, items: items,
      total_tax: tax ? tax.total_tax : null, total_excl_tax: tax ? tax.total_excl_tax : null, taxes: tax ? tax.taxes : [], doubts: doubts, settled: settled });
    reads.forEach(function (r) {
      if (r.credit_note && !out.credit_note) out.credit_note = r.credit_note;
      if (r.credit_note && out.credit_note && out.credit_note.validity_months == null) out.credit_note.validity_months = r.credit_note.validity_months;
      if (r.credit_note && out.credit_note && !out.credit_note.number) out.credit_note.number = r.credit_note.number;
      if (r.paid_amount && r.total === total && !out.paid_amount) { out.paid_amount = r.paid_amount; out.paid_currency = r.paid_currency; }
    });
    if (kind !== "avoir") out.credit_note = null;
    // Les lignes vues deux fois : même prix, et un mot du nom en commun.
    function wordsOf(x) { return strip(x.label_clean).match(/[A-Z]{4,}/g) || []; }
    var kept = [];
    reads.forEach(function (r, k) {
      r.items.forEach(function (x) {
        var w = wordsOf(x), twice = x.named && !(total != null && x.line_total >= Math.abs(total)) && reads.some(function (o, j) {
          return j !== k && o.items.some(function (y) { return same(y.line_total, x.line_total) && wordsOf(y).some(function (z) { return w.indexOf(z) !== -1; }); });
        });
        if (twice && !kept.some(function (y) { return same(y.line_total, x.line_total) && wordsOf(y).some(function (z) { return w.indexOf(z) !== -1; }); })) kept.push(x);
      });
    });
    out.sure_items = kind === "ticket_cb" ? [] : kept;
    return out;
  }
  function money2(v) { return Math.abs(v).toFixed(2).replace(".", ","); }
  // Faut-il relire la photo autrement ? Seulement si un des trois champs clés hésite.
  function unsure(res) { var d = res.doubts; return !!(d.total && !res.settled || d.date || d.seller); }

  /* ---------------------------------------------------------- l'analyse */

  function analyse(text) {
    var lines = String(text || "")
      .split(/\r?\n/)
      .map(function (l) { return l.replace(/\s{2,}/g, " ").trim(); })
      .filter(function (l) { return l.length > 0; });

    if (lines.length < 2) {
      return { lisible: false, commentaire: "Le texte n'a pas pu être déchiffré sur cette photo." };
    }

    var joined = lines.join("\n");
    var header = lines.slice(0, 6).join("\n");
    var up = strip(joined);
    var total = pickTotal(lines);
    var seller = pickSeller(lines, joined);
    var article = pickArticle(lines, total);
    var date = pickDate(joined);

    var out = {
      type: "aucun", name: "", brand: "", seller: seller, purchaseDate: date,
      price: "", serial: "", warrantyMonths: "", amount: "", period: "", renew: "",
      nextDate: "", paoMonths: "", expiryDate: "", lisible: true, commentaire: ""
    };

    // Abonnement : le vocabulaire du prélèvement l'emporte sur l'enseigne.
    if (/ABONNEMENT|PRELEVEMENT|PRÉLÈVEMENT|RENOUVELLEMENT|MENSUEL|ESSAI GRATUIT|RESILIATION|RÉSILIATION/.test(up)) {
      out.type = "abonnement";
      out.name = pickPlan(lines) || seller || (article ? article.label : "Abonnement");
      out.amount = total ? String(total) : "";
      out.period = /ANNUEL|PAR AN|\/ AN/.test(up) ? "annuel" : "mensuel";
      // Un abonnement se reconduit, sauf mention franche du contraire. On
      // évite « résilier », qui figure sur presque toutes les factures sous
      // forme de lien, et « se termine le », qui désigne souvent un essai.
      out.renew = STOPS.test(up) ? "0" : "1";
      out.nextDate = pickDateNear(joined, ["PROCHAIN", "PRELEVEMENT", "PRÉLÈVEMENT", "RENOUV", "ECHEANCE", "ÉCHÉANCE", "FIN D", "DEBITE", "DÉBITÉ"], true);
      out.purchaseDate = "";
      out.commentaire = "Lu comme un abonnement : vérifie le montant et la date d'échéance.";
      return finish(out, article, total, lines);
    }

    // Une garantie écrite sur le ticket, ou un objet qui en a une : c'est une
    // garantie, quel que soit le produit et quelle que soit sa durée.
    var winfo = warrantyInfo(joined);
    var headStores = lines.slice(0, 8).join("\n");
    var isConsumable = matchBrand(headStores, CONSUMABLE) || (CONSUMABLE_WORDS.test(up) ? "repas ou carburant" : "");
    var isGrocery = matchBrand(headStores, GROCERY);
    var aLabel = article ? strip(article.label) : "";
    var aMaker = article ? makerOf(article.label) : "";
    var aGoods = !!article && GOODS.test(aLabel);
    var aFood = !!article && FOOD.test(aLabel) && !aGoods && !aMaker;
    var durableStore = matchBrand(headStores, DURABLE) || (DURABLE.indexOf(seller) !== -1 ? seller : "");
    var looksGood = !!article && (aGoods || aMaker || (isGrocery ? article.price >= 25 && !aFood : !aFood));
    if (!isConsumable && (
          (winfo.months && (looksGood || (durableStore && !aFood))) ||
          (durableStore && total >= 5 && !aFood) ||
          (article && (aMaker || aGoods) && !aFood))) {
      out.type = "garantie";
      // Le ticket fait foi : la durée écrite est appliquée telle quelle, même
      // courte (« garantie 6 mois » → 6 mois). Sans durée écrite, rien n'est
      // inventé : la durée reste à préciser sur la fiche.
      var stated = Number(winfo.months) || 0;
      out.warrantyMonths = stated ? String(stated) : "";
      out.name = article ? article.label : "Achat " + (durableStore || seller || "");
      out.brand = aMaker || (seller && strip(seller) === "IKEA" ? "IKEA" : "");
      var how = winfo.kinds.indexOf("extension") !== -1 ? "extension de garantie comprise"
        : winfo.kinds.indexOf("constructeur") !== -1 ? "garantie constructeur"
        : winfo.kinds.indexOf("à vie") !== -1 ? "garantie à vie, suivie sur 10 ans"
        : "";
      out.commentaire = !stated
        ? "Aucune durée de garantie écrite sur le ticket : précise-la sur la fiche."
        : "Garantie de " + stated + " mois lue sur le ticket" + (how ? " (" + how + ")" : "") + ".";
      return finish(out, article, total, lines);
    }

    // Péremption : une PAO ou une date limite imprimée, sur un produit qui en a.
    var pao = (matchBrand(headStores, PHARMA) || COSMETIC.test(aLabel || up)) ? paoFrom(joined) : "";
    var dlu = /DLUO|\bDLC\b|A CONSOMMER|À CONSOMMER|\bEXP\b|PEREMPTION|PÉREMPTION/.test(up);
    if (pao || dlu) {
      out.type = "peremption";
      out.name = article ? article.label : (seller || "Produit");
      out.paoMonths = pao;
      out.commentaire = pao
        ? "Symbole de période après ouverture détecté : " + pao + " mois."
        : "Date limite détectée sur l'étiquette.";
      return finish(out, article, total, lines);
    }

    var durable = matchBrand(header, DURABLE) || (DURABLE.indexOf(seller) !== -1 ? seller : "");
    var maker = article ? makerOf(article.label) : "";
    var goods = article && GOODS.test(strip(article.label));
    var stated = statedWarranty(joined);
    var consumable = matchBrand(header, CONSUMABLE) || (CONSUMABLE_WORDS.test(up) ? "repas ou carburant" : "");
    var keepsake = matchBrand(header, KEEPSAKE);
    var pharma = matchBrand(header, PHARMA);
    var grocery = matchBrand(header, GROCERY);

    if (false) {
      out.type = "garantie";
      out.warrantyMonths = stated || warrantyFrom(joined) || "24";
      out.name = article ? article.label : "Achat " + durable;
      out.brand = maker;
      out.commentaire = stated
        ? "Garantie de " + stated + " mois imprimée sur le ticket."
        : durable
          ? "Enseigne de biens durables : garantie légale de 24 mois appliquée par défaut."
          : "Objet sous garantie : garantie légale de 24 mois appliquée par défaut.";
    } else if (consumable) {
      out.type = "aucun";
      out.commentaire = "Repas, carburant ou service : rien à suivre dans le temps.";
    } else if (pharma) {
      out.type = "peremption";
      out.name = article ? article.label : "Produit " + pharma;
      out.commentaire = "Pharmacie ou parfumerie : vérifie la période après ouverture sur le flacon.";
    } else if (grocery) {
      // En supermarché, c'est l'article cher qui trahit le non-alimentaire.
      if (article && article.price >= 25) {
        out.type = "justificatif";
        out.name = article.label;
        out.commentaire = "Article non alimentaire repéré dans des courses : gardé comme preuve d'achat.";
      } else {
        out.type = "aucun";
        out.commentaire = "Courses alimentaires : rien à suivre dans le temps.";
      }
    } else if (keepsake || total >= 15) {
      out.type = "justificatif";
      out.name = article ? article.label : (seller || "Ticket");
      out.commentaire = "Aucune date à suivre, mais le ticket vaut comme preuve d'achat.";
    } else {
      out.type = "aucun";
      out.commentaire = "Rien d'identifiable à suivre sur ce ticket.";
    }
    return finish(out, article, total, lines);
  }

  function finish(out, article, total, lines) {
    // Plusieurs articles qui comptent sur le même document : on les liste
    // tous, l'application laisse cocher ceux à suivre.
    if (lines && (out.type === "garantie" || out.type === "justificatif")) {
      var many = articleCandidates(lines, total).filter(function (c) { return c.price >= 15; }).slice(0, 8);
      if (many.length > 1) {
        out.articles = many.map(function (c) { return { name: c.label.slice(0, 60), brand: "", price: String(c.price) }; });
      }
    }
    if (out.type === "garantie" || out.type === "justificatif") {
      // Quand la ligne d'article et le total ne diffèrent que de quelques
      // centimes, l'écart est de la taxe ou de l'arrondi — c'est le total qui a
      // été payé. Un écart plus large veut dire qu'il y a un deuxième article,
      // et là c'est bien le prix de la ligne qui compte.
      if (article && total && total >= article.price && total - article.price <= Math.max(1, total * 0.01)) out.price = String(total);
      else if (article) out.price = String(article.price);
      else out.price = total ? String(total) : "";
    }
    if (out.name) out.name = out.name.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!out.name && out.type !== "aucun") out.name = out.seller || "Ticket";
    return out;
  }

  /* --------------------------------------------- e-mails collés (texte) */

  function analyseEmail(text) {
    var body = String(text || "");
    var cut = body.lastIndexOf("Voici l'e-mail :");
    if (cut !== -1) body = body.slice(cut + 16);
    var res = analyse(body);
    // Un e-mail de confirmation est rarement un ticket de caisse : on insiste
    // sur l'abonnement et la commande.
    var up = strip(body);
    if (res.type === "aucun" && /COMMANDE|FACTURE|RECU|REÇU|PAIEMENT/.test(up)) {
      res.type = "justificatif";
      res.commentaire = "Confirmation de commande : gardée comme preuve d'achat.";
      if (!res.name) res.name = res.seller || "Commande";
    }
    return res;
  }

  /* -------------------------------------------------------- la capacité */

  var PDF_MARK = "Texte extrait du PDF :";

  /* Un long ticket photographié en plusieurs morceaux, du haut vers le bas.
   * Deux photos qui se suivent se chevauchent souvent de quelques lignes : on
   * retrouve ce chevauchement et on ne le garde qu'une fois, sinon un article
   * à cheval sur deux photos compterait double. */
  function normLine(l) { return strip(l).replace(/[^A-Z0-9]/g, ""); }
  function sameLine(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    var n = Math.max(a.length, b.length);
    if (n < 6) return false;
    // Une ou deux lettres mal lues d'une photo à l'autre.
    var prev = [], cur, i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur = [i];
      for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
      prev = cur;
    }
    return prev[b.length] <= Math.max(1, Math.floor(n * 0.15));
  }
  function mergeParts(texts) {
    var acc = [];
    texts.forEach(function (t, part) {
      var lines = String(t || "").split(/\r?\n/).filter(function (l) { return l.trim(); });
      if (!part || !acc.length) { acc = acc.concat(lines); return; }
      var a = acc.map(normLine), b = lines.map(normLine), best = 0;
      var max = Math.min(a.length, b.length, 20);
      for (var k = max; k >= 1 && !best; k--) {
        var hits = 0, long = 0;
        for (var i = 0; i < k; i++) {
          if (sameLine(a[a.length - k + i], b[i])) { hits++; if (b[i].length >= 6) long++; }
        }
        if (long >= 1 && hits >= Math.ceil(k * 0.7)) best = k;
      }
      acc = acc.concat(lines.slice(best));
    });
    return acc.join("\n");
  }

  /* Du ticket lu à la fiche proposée : les règles habituelles choisissent le
   * type et le nom ; magasin, date et total viennent des lectures comparées. */
  function euros(v) { return Math.abs(v).toFixed(2).replace(".", ",") + " €"; }
  function addMonths(date, n) {
    var p = date.split("-").map(Number), last = new Date(Date.UTC(p[0], p[1] - 1 + n + 1, 0)).getUTCDate();
    var d = new Date(Date.UTC(p[0], p[1] - 1 + n, Math.min(p[2], last)));
    return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  function toSheet(res) {
    var texts = res.texts, main = texts[0], d = res.doubts, doutes = {}, k;
    var found = (res.merchant.name ? 1 : 0) + (res.purchase_date ? 1 : 0) + (res.total != null ? 1 : 0);
    // Le texte qui porte le bon total sert à nommer l'article.
    for (k = 0; k < texts.length; k++) if (res.total != null && Math.abs(readTicket(texts[k]).total || 0) === Math.abs(res.total)) { main = texts[k]; break; }
    var out = analyse(main);
    if (out.lisible === false || (!found && res.confidence < 45)) return { lisible: false, commentaire: "Le texte n'a pas pu être déchiffré sur cette photo." };
    if (out.type === "abonnement") {
      if (!out.seller && res.merchant.name) out.seller = res.merchant.name;
      if (d.total) doutes.amount = d.total;
      out.doutes = doutes;
      return out;
    }
    var T = res.total == null ? null : Math.abs(res.total), oldTotal = pickTotal(cleanLines(main)), kind = res.document_type;
    out.seller = res.merchant.name || "";
    out.purchaseDate = res.purchase_date || "";
    if (d.seller) doutes.seller = d.seller;
    if (d.date) doutes.purchaseDate = d.date;
    if (d.total) doutes.total = d.total;

    // Un nom d'article compte s'il se retrouve dans une autre lecture : un mot
    // déformé n'y est pas, ou pas pareil.
    var stores = {};
    (out.seller || "").split(/\W+/).forEach(function (w) { stores[strip(w)] = 1; });
    function confirmed(label) {
      return (strip(label).match(/[A-Z]{4,}/g) || []).some(function (w) {
        if (stores[w] || /^(?:CARTE|CREDIT|DEBIT|BANCAIRE|SANS|CONTACT|T?OTAL|SOUS|MONTANT|VENTE|TICKET|CLIENT|REMISE|FIDELITE|PAIEMENT|INFORMATIONS?|CONSERVER|FACTURE|DESIGNATION|QUANTITE|UNITAIRE|PART|DONT)$/.test(w)) return false;
        return texts.filter(function (t) { return strip(t).indexOf(w) !== -1; }).length > 1;
      });
    }
    // Facture dont les lignes sont hors taxes : Lapse garde ce qui a été payé.
    var net = Math.abs(res.total_excl_tax || 0), ttc = net && T && same(Math.abs(sumOf(res.items)), net, 0.021) ? T / net : 1;
    // La lecture structurée tombe juste : ses lignes nomment mieux les articles.
    var good = T != null && !d.articles && kind !== "ticket_cb" && kind !== "rachat" && kind !== "avoir";
    var lines = good ? res.items.filter(function (x) { return x.named && confirmed(x.label_clean) && x.line_total > 0 && strip(x.label_clean).replace(/[^A-Z]/g, "").length >= 4; }) : [];
    if (lines.length && (out.type === "garantie" || out.type === "justificatif")) {
      lines.sort(function (a, b) { return b.line_total - a.line_total; });
      var one = lines[0], paid = cents((one.line_total - one.discount + (one.eco_fee_mode === "ajoutee" ? one.eco_fee || 0 : 0)) * ttc);
      out.name = one.label_clean.slice(0, 60);
      out.brand = makerOf(one.label_clean) || out.brand;
      out.price = String(res.items.length === 1 && T != null ? T : paid);
      var many = lines.filter(function (x) { return x.line_total >= 15; }).slice(0, 8);
      delete out.articles;
      if (many.length > 1) out.articles = many.map(function (x) { return { name: x.label_clean.slice(0, 60), brand: makerOf(x.label_clean), price: String(cents((x.line_total - x.discount) * ttc)) }; });
      // Un ticket fait seulement de boissons ou de nourriture n'a pas de garantie.
      if (out.type === "garantie" && !out.warrantyMonths && lines.every(function (x) { return FOOD.test(strip(x.label_clean)); })) { out.type = "aucun"; out.commentaire = "Repas ou boisson : rien à suivre dans le temps."; }
    } else if (d.articles && (out.type === "garantie" || out.type === "justificatif")) {
      // La somme ne tombe pas juste : on ne propose que les lignes lues deux fois.
      var twice = res.sure_items.filter(function (x) { return x.line_total >= 15; }).sort(function (a, b) { return b.line_total - a.line_total; }).slice(0, 8);
      delete out.articles;
      out.name = twice.length ? twice[0].label_clean.slice(0, 60) : "";
      out.brand = twice.length ? makerOf(twice[0].label_clean) : "";
      out.price = String(twice.length ? cents(twice[0].line_total - twice[0].discount) : T);
      if (twice.length > 1) out.articles = twice.map(function (x) { return { name: x.label_clean.slice(0, 60), brand: makerOf(x.label_clean), price: String(cents(x.line_total - x.discount)) }; });
    } else if (out.price && (Number(out.price) === oldTotal || T == null || Number(out.price) > T)) out.price = T == null ? "" : String(T);
    // Un seul article au prix hors taxes : c'est le total payé qui compte.
    if (T && out.price && !out.articles && [1.2, 1.1, 1.055, 1.021].some(function (k) { return same(Number(out.price) * k, T, 0.021); })) out.price = String(T);
    if (T == null) delete out.articles;
    if (out.articles) {
      out.articles = out.articles.filter(function (x) { return confirmed(x.name); });
      if (out.articles.length < 2) delete out.articles;
    }
    if (out.name && (T == null || !confirmed(out.name)) && out.type !== "aucun") {
      out.name = ""; out.brand = "";
      if (!out.articles) out.price = T == null ? "" : String(T);
      doutes.name = "Nom de l'article difficile à lire : écris-le toi-même.";
    }
    if (d.articles && (out.articles || out.type === "garantie")) doutes.articles = d.articles;
    if (!out.name || out.name === "Ticket" || /^Achat /.test(out.name)) out.name = out.type === "aucun" ? "" : out.seller ? "Achat " + out.seller : "Ticket";

    // Le code de TVA imprimé devant l'article : « R Stabilisateur ».
    function bare(n) { return n.replace(/^[A-Za-z]\s+(?=[A-Za-zÀ-ÿ]{4})/, ""); }
    out.name = bare(out.name);
    (out.articles || []).forEach(function (x) { x.name = bare(x.name); });
    out.total = T == null ? "" : String(T);
    // Lapse compte en euros : un montant en francs suisses n'y entre pas tel quel.
    if (res.currency && res.currency !== "EUR" && T != null) {
      if (res.paid_amount && res.paid_currency === "EUR") {
        out.total = String(res.paid_amount);
        doutes.total = "Ticket de " + money2(T) + " " + res.currency + ", débité " + euros(res.paid_amount) + ".";
      } else {
        out.total = "";
        doutes.total = "Ticket de " + money2(T) + " " + res.currency + " : écris le montant en euros.";
      }
      out.price = out.total;
      delete out.articles;
    }

    if (kind === "avoir") {
      var n = res.credit_note && res.credit_note.validity_months;
      out.type = n && res.purchase_date ? "peremption" : "justificatif";
      out.name = "Avoir" + (out.seller ? " " + out.seller : "");
      out.brand = ""; out.warrantyMonths = ""; out.paoMonths = ""; out.price = out.total;
      out.expiryDate = n && res.purchase_date ? addMonths(res.purchase_date, n) : "";
      out.validite = n || 0;
      delete out.articles;
      out.commentaire = "C'est un avoir" + (T != null ? " de " + euros(T) : "") + (n ? ", valable " + n + " mois" : "") + ".";
      if (!n) doutes.name = "Aucune durée de validité lue : ajoute la date limite de l'avoir.";
    } else if (kind === "rachat") {
      out.type = "justificatif";
      out.name = "Rachat" + (out.seller ? " " + out.seller : "");
      out.brand = ""; out.warrantyMonths = ""; out.price = "";
      delete out.articles;
      out.commentaire = "Reçu de rachat : cet argent t'a été versé, il n'est pas compté comme un achat.";
    } else if (kind === "ticket_cb") {
      if (out.type === "garantie" || out.type === "peremption") out.type = "justificatif";
      out.name = out.type === "aucun" ? "" : "Paiement" + (out.seller ? " " + out.seller : "");
      delete out.articles;
      out.commentaire = "Reçu de carte bancaire : il prouve le paiement, pas l'achat. Garde aussi le ticket de caisse.";
    }
    out.document = kind;
    out.doutes = doutes;
    // Un conseil utile, seulement quand la photo est en cause.
    if (T == null && res.cut) out.conseil = "Le bas du ticket semble coupé : reprends la photo en entier.";
    else if ((T == null || !res.purchase_date) && res.confidence < 60) out.conseil = "Photo pâle ou floue : reprends-la bien à plat, en pleine lumière, pour une meilleure lecture.";
    return out;
  }

  // Le texte d'un PDF est exact : seules comptent les hésitations des règles.
  function pdfSheet(text) {
    var out = analyse(text), r = readTicket(text), total = pickTotal(cleanLines(text)), doutes = {};
    if (out.lisible === false || out.type === "abonnement") return out;
    out.total = total ? String(total) : r.total != null ? String(Math.abs(r.total)) : "";
    if (!out.total) doutes.total = "Total introuvable dans le PDF : écris-le toi-même.";
    else if (r.total != null && total && !same(Math.abs(r.total), total)) doutes.total = "Deux totaux possibles : " + money2(total) + " ou " + money2(r.total) + ".";
    if (!out.purchaseDate) doutes.purchaseDate = "Date introuvable dans le PDF : écris-la toi-même.";
    else if (r.purchase_date && r.purchase_date !== out.purchaseDate) doutes.purchaseDate = "Plusieurs dates sur la facture : vérifie que c'est celle de l'achat.";
    if (!out.seller) doutes.seller = "Nom du magasin introuvable : écris-le toi-même.";
    if (r.currency && r.currency !== "EUR") { out.total = ""; out.price = ""; doutes.total = "Facture en " + r.currency + " : écris le montant en euros."; }
    out.document = r.document_type === "facture" ? "facture" : "ticket";
    out.doutes = doutes;
    return out;
  }

  function run(input, opts) {
    var images = opts && opts.images;
    var prompt = typeof input === "string" ? input : "";
    var mark = prompt.indexOf(PDF_MARK);
    if (images && mark !== -1) {
      var res = pdfSheet(prompt.slice(mark + PDF_MARK.length));
      res.commentaire = (res.commentaire ? res.commentaire + " " : "") +
        "Texte lu directement dans le PDF.";
      return Promise.resolve(res);
    }
    if (images) {
      var list = images.length ? Array.prototype.slice.call(images) : [images];
      return readAll(list).then(function (res) {
        var out = toSheet(res);
        if (list.length > 1 && out.lisible !== false) out.commentaire = "Ticket lu en " + list.length + " photos, recollées en un seul. " + (out.commentaire || "");
        return out;
      }).catch(function (err) {
        return Promise.reject({ code: "upstream_error", message: "Lecture indisponible : " + (err && err.message || "") });
      });
    }
    return Promise.resolve(analyseEmail(typeof input === "string" ? input : ""));
  }

  var sample = function (input, opts) {
    return run(input, opts).then(function (v) { return { text: JSON.stringify(v), truncated: false, modelTierApplied: "quick" }; });
  };
  sample.json = run;
  sample.limits = function () {
    return Promise.resolve({
      maxPromptBytes: 262144,
      images: { maxCount: 6, maxInputBytes: 20971520, mediaTypes: ["image/jpeg", "image/png", "image/webp"] }
    });
  };

  window.__lapseLocalSample = sample;
  // Exposés pour les tests : l'analyse est vérifiable sans OCR, et la
  // lecture d'une image sans passer par l'application.
  window.__lapseAnalyse = analyse;
  window.__lapseAnalyseEmail = analyseEmail;
  window.__lapseMergeParts = mergeParts;
  window.__lapseOcr = ocr;
  window.__lapseRead = readTicket;
  window.__lapseCombine = combine;
  window.__lapseReadAll = readAll;
  window.__lapseSheet = toSheet;
  window.__lapsePhoto = openPhoto;
  window.__lapsePdf = pdfSheet;
})();
