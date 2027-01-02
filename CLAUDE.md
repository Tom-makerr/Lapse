# Lapse : règles de travail pour Claude

Le README explique l'app et où modifier quoi. Ce fichier dit comment travailler sur
ce dépôt avec quelqu'un qui aide Tom, le propriétaire. Réponds en français, simplement.

## Règles

- **Jamais rien directement sur `main`** : ce qui y arrive part en ligne (GitHub Pages).
- **Conflit avec le travail de Tom** : l'expliquer et attendre le choix avant de résoudre.
  Pour `index.html`, relancer `python3 build.py`.
- **Ni mot de passe ni clé secrète dans le code** : le dépôt est public.
- **L'app en local utilise la vraie base en ligne.** Tester avec un compte de test et de
  faux tickets.
- **`firestore.rules` et `serveur/` ne sont pas mis en ligne par GitHub.** Si une
  modification y touche, prévenir : c'est Tom qui doit les publier.
- Ne jamais demander de mot de passe dans la conversation. La connexion à GitHub se fait
  dans le navigateur.

## À chaque modification

1. Récupérer la dernière version de `main`, puis créer une nouvelle branche.
2. Modifier l'app dans `artifact/page.html`, jamais dans `index.html`. Lancer ensuite
   `python3 build.py`.
3. Augmenter le numéro de `CACHE` dans `sw.js` (`lapse-v18` → `lapse-v19`), sinon les
   téléphones risquent de garder l'ancienne version.
4. Lancer `sh tests/run.sh`. Si le dossier `tests/` n'est pas dans le dépôt, le dire : ne
   jamais annoncer des tests réussis sans les avoir lancés.
5. Publier l'aperçu (voir plus bas), puis attendre « c'est bon ».
6. Seulement après cet accord : envoyer la branche et créer une pull request avec un
   résumé clair et, si possible, une capture de l'aperçu. Donner le lien pour que Tom la relise.
7. Ne fusionner que si la personne confirme que Tom est d'accord.
8. Après la fusion, vérifier que https://tom-makerr.github.io/Lapse/ est à jour : le
   `CACHE` de son `sw.js` doit être le nouveau.

## L'aperçu

- Publier `artifact/page.html` dans un artefact privé, toujours le même :
  **« Lapse – Aperçu »**. Le chercher dans les artefacts de la personne avant d'en créer un.
- **Ne jamais modifier un artefact de Tom.** Le sien s'appelle « Lapse ».
- Garder les fonctions que la page demande à claude.ai : `assets`, `db`, `downloads`,
  `sample` (avec les images, pour lire les tickets) et `user`. Elles se déclarent sur
  l'artefact après la première publication ; les vérifier à chaque mise à jour.
- Donner le lien, la liste de ce qui a changé et la liste de ce qu'il faut tester.
- Si une correction est demandée, corriger et mettre à jour le même artefact.
- N'y mettre que de faux tickets.
- **Ce que l'artefact ne montre pas** : compte en ligne, mot de passe, Face ID,
  notifications, hors ligne, installation, lecture des tickets par OCR, rappels de
  produits, partage entre comptes, et tout ce qui est dans `runtime-local.js`,
  `runtime-online.js`, `scan-local.js`, `photo-ticket.js` ou `sw.js`. Si la modification
  y touche, le dire et faire tester en local avec `python3 serve.py`.
