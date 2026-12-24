/* Lapse — lecture de tickets sans modèle de langage
 *
 * Hors de claude.ai, personne ne lit le ticket à notre place. Ce fichier fait
 * le travail dans le navigateur, en deux temps :
 *
 *   1. OCR — Tesseract (WebAssembly), chargé à la demande, sur une image
 *      redressée en noir et blanc contrasté. Un ticket thermique mal imprimé
 *      reste difficile ; le prétraitement change beaucoup le résultat.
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
    "FEU VERT", "MIDAS", "SPEEDY", "POINT S", "EUROMASTER", "ICOZA",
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
    "TOTALENERGIES", "ESSO", "SHELL", "AVIA", "STATION SERVICE",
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
  var FOOD = /\bLAIT\b|\bPAIN\b|FROMAGE|YAOURT|BEURRE|OEUF|VIANDE|POULET|JAMBON|POISSON|FRUIT|LEGUME|POMME|BANANE|SALADE|TOMATE|PATES|\bRIZ\b|FARINE|SUCRE|CAFE MOULU|CAPSULES|\bTHE\b|BISCUIT|GATEAU|CHOCOLAT|BONBON|BIERE|\bVIN\b|SODA|\bEAU\b|JUS|CHIPS|SURGELE|PIZZA|SANDWICH|CROISSANT|BAGUETTE|PAPIER TOILETTE|ESSUIE.TOUT|LESSIVE|LIQUIDE VAISSELLE|SHAMPOING|DENTIFRICE|DEODORANT|COUCHES/;

  // Produits à date de péremption après ouverture (le pot ouvert « 12M »).
  var COSMETIC = /CREME|SERUM|SÉRUM|SHAMPOING|APRES.SHAMPOING|MASCARA|PARFUM|EAU DE TOILETTE|EAU DE PARFUM|LOTION|FOND DE TEINT|ROUGE A LEVRES|RAL\b|VERNIS|BAUME|SOIN|GEL DOUCHE|LAIT CORPS|DEMAQUILLANT|CORRECTEUR|POUDRE|FARD|CRAYON|SPF|SOLAIRE|HUILE/;

  // Enseignes de tout le reste : seulement pour bien nommer le vendeur.
  var OTHER_STORES = ["MONOPRIX", "PRINTEMPS", "GALERIES LAFAYETTE", "BHV", "LE BON MARCHE", "TATI", "LA HALLE",
    "VERTBAUDET", "OKAIDI", "ORCHESTRA", "AUBERT", "BOULANGER", "LEROY MERLIN", "ACTION", "HEMA", "FLYING TIGER",
    "SOSTRENE GRENE", "CASA", "ZODIO", "DU BRUIT DANS LA CUISINE", "ALICE DELICE", "NORAUTO"];

  var PHARMA = ["PHARMACIE", "PARAPHARMACIE", "SEPHORA", "NOCIBE", "NOCIBÉ", "MARIONNAUD", "YVES ROCHER", "KIKO"];

  var MONTHS = {
    janvier: 1, janv: 1, jan: 1, fevrier: 2, février: 2, fevr: 2, févr: 2, fev: 2, mars: 3,
    avril: 4, avr: 4, mai: 5, juin: 6, juillet: 7, juil: 7, aout: 8, août: 8,
    septembre: 9, sept: 9, sep: 9, octobre: 10, oct: 10, novembre: 11, nov: 11,
    decembre: 12, décembre: 12, dec: 12, déc: 12
  };

  /* ------------------------------------------------- prétraitement image */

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

  var worker = null;
  function getWorker(T) {
    if (worker) return Promise.resolve(worker);
    say("Préparation du lecteur de texte… (quelques secondes la première fois)");
    return T.createWorker("fra", 1, {
      logger: function (m) {
        if (m.status === "recognizing text") {
          say("Lecture du ticket… " + Math.round((m.progress || 0) * 100) + " %");
        } else if (m.status && m.status.indexOf("loading") === 0) {
          say("Téléchargement du lecteur de texte…");
        }
      }
    }).then(function (w) {
      worker = w;
      return w;
    });
  }

  function ocr(blob) {
    return loadTesseract()
      .then(function (T) {
        return toCanvas(blob).then(function (cv) {
          return getWorker(T).then(function (w) {
            say("Lecture du ticket…");
            return w.recognize(cv);
          });
        });
      })
      .then(function (res) {
        return (res && res.data && res.data.text) || "";
      });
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
    if (!brandRe[k]) brandRe[k] = new RegExp("(?:^|[^A-Z0-9])" + k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*") + "(?![A-Z0-9])");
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
  function fuzzyStore(header) {
    var words = strip(header).split(/[^A-Z0-9]+/);
    for (var i = 0; i < STORES.length; i++) {
      var k = strip(STORES[i]);
      if (k.length < 5 || /\s/.test(k)) continue;
      for (var j = 0; j < words.length; j++) if (words[j].length >= 4 && near(words[j], k)) return STORES[i];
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

  function ocrAll(list) {
    var texts = [];
    return list.reduce(function (p, blob, i) {
      return p.then(function () {
        if (list.length > 1) say("Lecture de la photo " + (i + 1) + " sur " + list.length + "…");
        return ocr(blob).then(function (t) { texts.push(t); });
      });
    }, Promise.resolve()).then(function () { return list.length > 1 ? mergeParts(texts) : texts.join("\n"); });
  }

  function run(input, opts) {
    var images = opts && opts.images;
    var prompt = typeof input === "string" ? input : "";
    var mark = prompt.indexOf(PDF_MARK);
    if (images && mark !== -1) {
      var res = analyse(prompt.slice(mark + PDF_MARK.length));
      res.commentaire = (res.commentaire ? res.commentaire + " " : "") +
        "Texte lu directement dans le PDF : relis les champs avant d'enregistrer.";
      return Promise.resolve(res);
    }
    if (images) {
      var list = images.length ? Array.prototype.slice.call(images) : [images];
      return ocrAll(list).then(function (text) {
        var res = analyse(text);
        if (list.length > 1) res.commentaire = "Ticket lu en " + list.length + " photos, recollées en un seul. " + (res.commentaire || "");
        res.commentaire = (res.commentaire ? res.commentaire + " " : "") +
          "Lecture faite par l'OCR du navigateur : relis les champs avant d'enregistrer.";
        return res;
      }).catch(function (err) {
        var code = err && err.message === "cdn" ? "upstream_error" : "upstream_error";
        return Promise.reject({ code: code, message: "OCR indisponible" });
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
})();
