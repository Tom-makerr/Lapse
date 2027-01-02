# Lapse

**Les dates qui coûtent de l'argent quand on les oublie.** Fin de garantie,
renouvellement d'abonnement, péremption d'un produit entamé, remplacement d'un
filtre — et les tickets qu'on garde juste comme preuve d'achat.

Une seule page, rien à installer. On se connecte avec un e-mail et un mot de
passe, et on retrouve ses fiches sur tous ses appareils. Elles sont chiffrées
avant de partir en ligne.

**[Essayer Lapse](https://VOTRE-NOM.github.io/lapse/)**

---

## Ce que ça fait

Tu enregistres ce qui est écrit sur le ticket ; l'app en déduit la date qui compte
et te prévient pendant qu'il est encore temps d'agir.

| Type | Ce que tu enregistres | Date calculée | Préavis par défaut |
| --- | --- | --- | --- |
| Garantie | Date d'achat, durée, prix, vendeur, n° de série | Achat + durée écrite sur le ticket ; sans durée écrite, « À préciser » | 30, 14, 7 et 1 jour, puis le jour même |
| Abonnement | Prochaine échéance, montant, périodicité, prélèvement récurrent ou non, lien de résiliation | L'échéance. Un prélèvement récurrent se reporte tout seul à chaque période, et les prélèvements sont comptés ; sinon la date est la dernière | 7 jours |
| Péremption | Date d'ouverture + PAO, ou date limite imprimée | La plus proche des deux | 30 jours |
| Entretien | Dernier remplacement, intervalle | Dernier + intervalle | 14 jours |
| À garder | Date d'achat, prix, vendeur | Aucune — le ticket est gardé comme preuve | — |

Chaque produit a aussi une **catégorie** (Électroménager, Informatique, Jardin…) et,
si on veut, une sous-catégorie. Elle est proposée toute seule et se change d'un appui ;
elle sert à filtrer l'inventaire, à chercher et à l'export. Elle ne change jamais le
type, la durée de garantie, une date ou un rappel.

L'accueil ne montre pas des chiffres à interpréter : il met en tête la seule chose
à faire maintenant, avec le bouton qui la fait. Résilier un essai, noter un
prélèvement, marquer un filtre remplacé, jeter un produit périmé. Les garanties,
elles, ne portent aucun bouton : faire jouer le SAV ou revendre, c'est ta décision.

Dans la fiche d'une garantie, deux générateurs : une **lettre de mise en œuvre de
la garantie légale de conformité**, préremplie et appuyée sur les articles L.217-3
et L.217-7 du code de la consommation ; et une **annonce de revente** qui met en
avant la garantie restante et la preuve d'achat.

**Partager** propose deux chemins avec le compte en ligne : un autre compte Lapse,
par son adresse e-mail (voir plus bas), ou une autre application. Ailleurs, le second
part directement. Il ouvre la feuille de partage du téléphone avec le vrai fichier : le PDF
d'une facture, la photo d'un ticket, ou les deux. Une fiche sans document part en
quelques lignes de texte (nom, vendeur, date d'achat, prix, échéance), jamais avec le
n° de série, les notes ou le lien de résiliation. Ce chemin ne passe par aucun serveur, et la
position GPS d'une photo est retirée de la copie partagée, sans toucher à l'image. Là
où le partage n'existe pas, le bouton propose d'enregistrer le fichier, ou copie le texte.

---

Un **guide d'utilisation** illustré de 31 pages (dossier `guide/`)
est dans l'app : Réglages → Guide d'utilisation.

## Démarrer

Ouvre `index.html`. C'est tout.

Sur téléphone, depuis la version en ligne : **Partager → Sur l'écran d'accueil**
(Safari) ou **Installer l'application** (Chrome). Lapse s'ouvre alors comme une
app, y compris sans réseau.

Si ton navigateur refuse IndexedDB sur `file://` — les photos de tickets ne
s'enregistrent alors pas — sers le dossier :

```bash
python3 serve.py
```

Puis va sur http://localhost:8000.

### Publier sur GitHub Pages

Dans les réglages du dépôt : **Settings → Pages → Source : Deploy from a branch →
`main` / `(root)`**. Le site est en ligne une minute plus tard, et le lien se
partage à n'importe qui.

---

## Deux versions, un seul code

Lapse tourne dans deux mondes. Le code applicatif est strictement le même ; seule
la couche de stockage change, et elle expose la même interface des deux côtés.

| | Sur GitHub Pages | Sur claude.ai |
| --- | --- | --- |
| Fiches | Firestore (Europe), chiffrées sur l'appareil | Espace privé lié au compte Claude |
| Photos et PDF | Firestore, chiffrés sur l'appareil | Stockage de fichiers de l'app |
| Export CSV, PDF | Oui | Oui |
| Sauvegarde complète et restauration (JSON, photos comprises) | Oui | Oui |
| Export vers l'agenda | Fichier `.ics` avec rappels | Texte iCalendar à copier |
| Hors ligne, installable sur l'écran d'accueil | Oui | Non |
| Notifications | Oui — même app fermée (sur iPhone : iOS 16.4 et Lapse sur l'écran d'accueil) | Non |
| Question secrète, verrouillage par Face ID ou mot de passe | Oui | Le compte Claude |
| Vérification des rappels de produits (RappelConso) | Oui | Non |
| Lecture automatique des tickets | Oui — OCR du navigateur | Oui — par Claude |
| Import d'e-mail | Oui — analyse du texte | Oui — par Claude |
| Synchronisation entre appareils | Oui | Oui |
| Partage vers un autre compte Lapse | Oui | Non |
| Comptes | E-mail et mot de passe (Firebase Authentication) | Le compte Claude |
| Chiffrement au repos | Oui — AES-GCM, clé enfermée par le mot de passe | Stockage de la plateforme |

Sur le site, `runtime-local.js` se fait passer pour le runtime d'artifact : il installe
`window.claude.use(nom)` et rend un stockage, un magasin de fichiers, un
enregistreur et une identité d'appareil. Si `window.claude` existe déjà, il ne
touche à rien.

### Le compte en ligne

`runtime-online.js` prend la main quand `compte-config.js` contient un projet
Firebase. La connexion passe par Firebase Authentication, les données par
Firestore, avec une copie sur l'appareil pour marcher sans réseau.

- **Chiffrement.** Une clé AES-GCM tirée au hasard chiffre fiches et pièces
  jointes avant l'envoi. Elle est enfermée deux fois : par le mot de passe et
  par la réponse à la question secrète (PBKDF2, 600 000 itérations). Le serveur
  ne reçoit que du bruit. Restent lisibles : l'e-mail, la
  question (pas la réponse), les dates et les tailles.
- **Mot de passe oublié.** Un e-mail permet d'en choisir un autre, puis la
  réponse secrète rouvre les fiches. Sans elle, elles sont perdues.
- **Accès.** `firestore.rules` limite chacun à son propre dossier, à sa fiche
  d'annuaire et aux partages qu'il envoie ou reçoit. La clé web de
  `compte-config.js` est publique par nature : ce sont ces règles qui protègent.
- **Fiches d'avant.** S'il y a des fiches sur l'appareil, Lapse propose de les
  garder. La copie d'origine s'efface trente jours après un transfert vérifié.
  « Commencer sans » n'efface rien : la proposition reste dans Réglages.

Pour ta propre copie : crée un projet Firebase, active la connexion par e-mail,
publie `firestore.rules`, puis remplace `compte-config.js`. Avec
`window.LAPSE_CLOUD = null;`, Lapse garde des comptes locaux.

### Partager avec un autre compte Lapse

L'expéditeur donne une adresse e-mail. Le destinataire est prévenu, même app
fermée, puis accepte ou refuse. Accepter crée une copie indépendante dans ses
fiches ; sans réponse, la demande expire après trente jours.

- **Chiffrement.** Chaque compte a une paire de clés ECDH P-256. La clé privée est
  rangée avec les fiches, chiffrée comme elles ; la clé publique est dans
  `annuaire/{SHA-256 de l'e-mail}`. Chaque partage tire une clé éphémère, puis
  HKDF et AES-GCM avec un iv neuf par élément. La clé du compte ne sort jamais.
- **Ce qui reste lisible du serveur.** L'e-mail de l'expéditeur, les deux numéros de
  compte, les dates, l'état et les tailles. Le nom, la fiche et les fichiers sont illisibles.
- **Limite.** La clé publique vient de l'annuaire : un serveur malveillant pourrait y
  mettre la sienne et lire les partages à venir. Il n'y a pas de code à comparer
  entre les deux personnes. Le nom affiché est celui que l'expéditeur a choisi ;
  seule son adresse e-mail est vérifiée.
- **Ménage.** Il est fait par les appareils, à l'ouverture de l'app. Si personne ne
  revient, un partage expiré reste sur le serveur, chiffré.
- **Notification.** `PUT /partage` dans `serveur/worker.js` : texte fixe, vingt par
  jour et par expéditeur.

### Secrets et limites

- **Aucune clé privée dans l'app ni dans le dépôt.** La clé web de Firebase et la clé
  publique des notifications sont publiques par nature. La clé privée des notifications,
  `CLE_RAPPELS`, est un secret de Cloudflare (`wrangler secret put CLE_RAPPELS`).
- **Partages** : vingt par jour et par compte, tenus par `firestore.rules` (`quotas/{uid}`).
- **Programme d'envoi** : trente demandes par minute et cinq cents par jour et par compte.
- **Connexion** : Firebase Authentication ralentit lui-même les essais répétés.
- **Pas limité** : le nombre de lectures et d'écritures dans son propre dossier.
  Firestore ne sait pas le compter.

Pour publier une mise à jour, dans cet ordre : `serveur/base.sql`,
`serveur/worker.js`, `firestore.rules`, puis le site.

### Les comptes locaux, sans projet Firebase

À l'ouverture, et après chaque déconnexion, Lapse propose de se connecter ou de
créer un compte (prénom, nom, mot de passe).
Le compte vit dans ce navigateur : chacun a ses fiches, rangées sous
`data/users/<compte>/`, et on passe de l'un à l'autre en se déconnectant.

Le mot de passe n'est enregistré nulle part. Seule son empreinte l'est —
PBKDF2-SHA256, 150 000 itérations, avec un sel tiré au hasard par compte.

**Le mot de passe est aussi la clé.** Une seconde dérivation, avec un sel
distinct, produit une clé AES-GCM 256 bits. Chaque fiche et chaque pièce
jointe est chiffrée avec elle avant d'être écrite : `localStorage` et
`IndexedDB` ne contiennent que du bruit. En mémoire, pendant que tu es
connecté, les fiches sont en clair — c'est ce qui permet de les afficher.

**La clé de données** est tirée au hasard à la création du compte. Elle est
enfermée par le mot de passe, et une seconde fois par la réponse à une
**question secrète** choisie à la création du compte (dans une liste, ou écrite
par l'utilisateur). La réponse n'est enregistrée nulle part ; majuscules,
accents, espaces et ponctuation ne comptent pas.
**Mot de passe oublié** : on répond à la question, la clé de données se rouvre,
et on choisit un nouveau mot de passe. Cinq mauvaises réponses de suite
imposent cinq minutes d'attente. Changer de mot de passe ne rechiffre rien,
seule l'enveloppe change. La question se change dans Réglages. Les comptes
créés avec l'ancienne clé de secours peuvent toujours s'en servir.

Ce que la question ne protège pas : quelqu'un qui connaît ou devine la réponse.
Mieux vaut une réponse que personne d'autre ne connaît.

**Le verrouillage à l'ouverture** se règle dans Réglages :

- *Aucun* : on reste connecté, la clé dort sur l'appareil, à côté des données.
- *Mot de passe* : la clé ne vit que le temps de l'onglet.
- *Face ID ou Touch ID* : une clé d'accès de l'appareil. Quand le navigateur
  sait en tirer un secret (extension PRF : Safari 18, Chrome récents), ce secret
  enferme la clé de données, qui ne dort plus nulle part en clair. Sinon, Face ID
  ne fait que barrer l'entrée. Face ID se lance tout seul à l'ouverture, sans
  appuyer sur un bouton ; le mot de passe reste toujours possible.

Avec un verrouillage, l'app se referme quand on la quitte plus de cinq minutes.

Les comptes créés avec une version précédente s'ouvrent comme avant ; l'app
leur propose de choisir une question secrète.

**Ce que ça protège :** les fiches ne sont pas lisibles en clair, et deux
comptes sur le même appareil ne se voient pas. Avec un verrouillage, quelqu'un
qui prend l'appareil tombe sur l'écran de déverrouillage.
**Ce que ça ne protège pas :** sans verrouillage, quelqu'un qui sait fouiller le
stockage du navigateur trouve la clé à côté du coffre. Et sans question
secrète, un mot de passe oublié reste irrécupérable. D'où aussi la
**sauvegarde complète** dans Réglages : un fichier JSON avec les fiches, les
réglages et les photos, à restaurer sur n'importe quel appareil.

**Les sons** (Réglages → Sons, activés par défaut) sont calculés dans la page par
`notesToWave()`, sans fichier audio : un toucher feutré à chaque appui et sur un
interrupteur, un souffle au départ du scan, puis trois notes si tout est lu ou deux
s'il reste un champ à vérifier. L'app se déclare « ambiante » : la musique en cours
n'est pas coupée. `toastSound()` choisit le son qui suit un message.

Dans Réglages, on peut aussi **changer de mot de passe** — tout est rechiffré
avec la nouvelle clé — et **supprimer le compte**, ce qui efface ses fiches et
ses photos de l'appareil sans toucher aux autres comptes.

Ouverte en `file://`, la page n'a pas accès à WebCrypto : Lapse reste alors
sur une identité d'appareil, sans mot de passe ni chiffrement, plutôt que de
faire semblant.

`scan-local.js` lit les tickets sans modèle de langage, en deux temps : **Tesseract**
(WebAssembly, chargé à la demande) sur une image redressée en noir et blanc
contrasté, puis un analyseur écrit pour les tickets français — date, total,
enseigne, articles un par un (prix, quantité, remise, éco-participation), et déduction
du type de fiche. Il reconnaît une
centaine d'enseignes, le vocabulaire de l'abonnement, le symbole de période après
ouverture et les durées de garantie annoncées.

Le ticket est lu deux à cinq fois, avec des nettoyages différents, et les lectures
sont comparées entre elles puis au ticket lui-même (somme des articles, TVA, dates
plausibles, devise). Ce qui ne concorde pas est entouré, avec la raison ; ce qui est
illisible reste vide. Rien n'est envoyé : tout se fait sur l'appareil.

### Les catégories de produits

Trois mots à ne pas confondre :

- le **type** (Garantie, Abonnement, Péremption, Entretien, À garder) dit quelle date suivre ;
- la **famille** (champ `category`) règle la durée après ouverture d'un produit entamé ;
- la **catégorie** (champs `productCat` et `productSub`) dit ce qu'est le produit.

Une seule liste dans `artifact/page.html`, `PRODUCTS` : clé, nom, mots, marques,
vendeurs et sous-catégories. Ajouter une catégorie, c'est ajouter une entrée ; ne change
pas une clé déjà utilisée, elle est écrite dans les fiches.

`classify(nom, marque, vendeur)` classe sans réseau : l'expression la plus longue trouvée
dans le nom, puis la marque et le vendeur, seulement s'ils ne font qu'un genre de produit
(Bose, Norauto ; jamais Samsung, Darty ou Amazon). Sinon « Autre » : un mot à double sens
seul (robot, casque, batterie, table…) ne désigne rien.

Un abonnement n'a pas de catégorie. Celle d'un produit entamé vient de sa famille. Une
fiche sans catégorie enregistrée est classée à l'affichage, sans être réécrite ; la
catégorie s'enregistre quand on modifie la fiche, et un choix fait à la main ne bouge plus.

### Les abonnements qui augmentent

Importer la nouvelle facture d'un abonnement déjà suivi propose de **mettre à
jour la fiche** plutôt que d'en créer une seconde. Si le montant a changé, la
hausse est datée et gardée : la fiche affiche le prix d'origine, chaque
changement, et ce que ça coûte de plus sur un an.

### Rappels de produits

Dans Réglages → Rappels de produits, Lapse compare la marque et le modèle de tes
fiches avec **RappelConso**, la base officielle des rappels. Seule la marque est
envoyée à data.economie.gouv.fr ; la comparaison avec le modèle se fait sur
l'appareil. Une correspondance reste un « peut-être » : la fiche officielle, avec
ses numéros de lot, tranche. La vérification peut tourner seule une fois par mois.

### Ce que l'OCR fait moins bien que Claude

L'OCR lit des caractères, il ne comprend pas le ticket. En pratique :

- **le nom de l'article** est le point faible — une ligne de caisse abrégée
  (« TV LED TCL 55C645 ») passe, un libellé tronqué ou mal imprimé donne du
  charabia ;
- **un ticket thermique pâli, froissé ou photographié de biais** descend vite en
  qualité ; à plat, bien éclairé, ça tient ;
- **les cas ambigus** — un gros achat non alimentaire noyé dans des courses — sont
  tranchés par des règles de seuil, pas par du jugement.

**Le logo donne le vendeur.** Lapse lit d'abord le logo, en haut du papier : c'est la
marque du vendeur, et elle passe avant la raison sociale écrite en petit. La ville
ou le nom du magasin est rangé à part (« Point de vente »). Une carte bancaire, la
marque d'un produit, un label ou un transporteur ne sont jamais le vendeur. Sans
logo lisible, c'est le nom écrit en haut, puis la société ; sinon le champ reste vide.

**Facture ou ticket, c'est le bouton qui décide.** « Importer une facture » donne une
facture (photo d'une ou plusieurs pages, PDF ou image), le scan donne un ticket, et
rien ne change tout seul : si le papier ressemble à l'autre type, Lapse pose la
question. Une facture garde en plus son numéro, le total HT, la TVA, le total TTC et
les dates de commande, de livraison et de paiement. L'inventaire a un onglet
« Factures » et un onglet « Tickets » dès la première facture.

**Plusieurs articles, une seule fiche.** Un ticket ou une facture qui porte plusieurs
articles reste un seul document : ils sont tous listés, même les petits prix, dans
l'ordre du papier (60 au plus). Avant de confirmer, on corrige le nom, le prix ou la
catégorie d'un article, on en retire ou on en ajoute. La fiche s'appelle par exemple
« Leroy Merlin · 4 articles », son prix est le total payé, et un seul rappel vaut pour
tout le ticket. Si la somme des articles ne tombe pas sur le total, la liste est gardée
et l'écart est signalé : rien n'est inventé.

Sur la fiche, toucher un article ouvre son détail. « Suivre à part » lui crée sa propre
fiche, pour une garantie plus longue par exemple : elle garde le lien avec le ticket
(`ticketId`) et son prix n'est compté qu'une fois dans les totaux. La lettre SAV et
l'annonce de revente demandent d'abord quel article est concerné. Une photo ou un PDF
n'est effacé que lorsque plus aucune fiche ne s'en sert.

Un PDF est lu sur ses quatre premières
pages, et quand il porte du texte (une facture reçue par mail, pas un scan),
ce texte est lu directement, sans passer par l'OCR.

L'écran de vérification existe pour ça : rien n'est enregistré sans que tu aies
relu les champs. La première lecture télécharge le modèle de langue (~2 Mo), puis
il reste en cache.

---

## Confidentialité

Avec le compte en ligne, fiches et fichiers partent chiffrés, partages compris. Avec
un compte local, rien ne part. Pas de télémétrie, pas d'autre appel réseau que
PDF.js et de Tesseract, chargés depuis leur CDN, et de
RappelConso si tu lances la vérification (seules les marques sont envoyées).
Le détail est dans `confidentialite.html` ; **avant de publier, remplace les
deux champs entre crochets des mentions légales** par ton nom et une adresse
de contact. Tes fiches et tes photos
restent dans ton navigateur ; vider les données du site les efface. La
sauvegarde complète est là pour partir avec.

---

## Dans le dépôt

| Fichier | À quoi il sert |
| --- | --- |
| `index.html` | L'application. Tout est dedans : HTML, CSS, JavaScript. |
| `runtime-local.js` | Le stockage navigateur, chargé avant l'app. |
| `scan-local.js` | L'OCR et l'analyse des tickets, sans modèle de langage. |
| `photo-ticket.js` | Redresse la photo, y découpe le logo du magasin et le compare à ceux des fiches déjà gardées. |
| `sw.js` | Le service worker : l'app s'ouvre hors ligne, réseau d'abord quand il répond. |
| `build.py` | Reconstruit `index.html` à partir de `artifact/page.html`. |
| `confidentialite.html` | La politique de confidentialité et les mentions légales. |
| `tests/` | Les tests de l'analyseur de tickets, des tickets à plusieurs articles, des catégories et du partage, sur des tickets fictifs. |
| `serve.py` | Un serveur statique, si `file://` coince. |
| `icon.svg` | Le favicon : le ticket de caisse qui retombe en L, noir ou blanc selon le thème. |
| `logo/` | Le logo : le L seul (symbole) et le nom complet, une seule couleur, fond transparent. Le « APSE » est en Playfair Display (licence OFL). |
| La police | Inter Tight (licence SIL OFL 1.1), rangée dans la page : aucun appel extérieur. |
| Les logos de marques | Simple Icons (CC0), dans `artifact/page.html` (`BRANDS`). Ils servent seulement à reconnaître une fiche ; chaque marque reste à son propriétaire. |
| `icon-180.png`, `icon-192.png`, `icon-512.png` | L'icône pleine, pour l'écran d'accueil. |
| `manifest.webmanifest` | De quoi l'installer sur l'écran d'accueil d'un téléphone. |
| `artifact/page.html` | La source telle que publiée sur claude.ai, sans l'enveloppe HTML. |

Après une modification de `artifact/page.html`, `python3 build.py` régénère
`index.html`.

Les tests de l'analyseur de tickets, des tickets à plusieurs articles, des catégories et du
partage tournent sans navigateur :

```bash
sh tests/run.sh
```

Sur Mac, ils utilisent JavaScriptCore, livré avec le système ; ailleurs, Node.
Les tickets de `tests/fixtures.js` sont fictifs.

### Où regarder pour modifier

| Pour changer… | Cherche dans `index.html` |
| --- | --- |
| Couleurs, rayons, ombres | le bloc `:root` en haut du `<style>` |
| Le calcul d'une échéance | `function dueDate` |
| Le classement par urgence | `severity`, `rankOf`, `byPriority` |
| Les phrases affichées | `advice` et `shortPhrase` |
| La lettre SAV | `function savLetter` |
| L'annonce de revente | `function resaleListing` |
| Ce qui est partagé, et le nom des fichiers | `sharePapers`, `shareCard`, `paperName` |
| Ce qui part vers un autre compte Lapse, et ce qui en arrive | `sharedCard`, `cardToItem` |
| Les consignes de lecture des tickets | les variables `RULES` et `SHAPE` |

---

## Limites connues

- **Notifications app fermée.** Elles partent le matin à 9 h (heure de Paris)
  d'un petit programme hébergé chez Cloudflare, qui ne reçoit que des textes
  chiffrés. Sur iPhone, il faut iOS 16.4 et Lapse sur l'écran d'accueil. Elles
  demandent un compte en ligne.
- **Pas d'inventaire commun à plusieurs personnes.** « Partager » envoie une copie,
  pas un accès aux fiches.
- **L'agenda n'est pas synchronisé.** Le fichier `.ics` est une photo à l'instant
  de l'export ; une fiche modifiée ensuite se réexporte.
- **Quatre pages de PDF lues** au plus.
- **Pas de scan de code-barres.**
- **L'OCR local ne vaut pas la lecture par Claude** sur un ticket abîmé : voir
  plus haut.

---

## Licence

MIT.
