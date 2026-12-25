/* Le projet Firebase de Lapse. Ces valeurs sont publiques par nature : elles
   disent à quel projet parler, pas qui a le droit d'y lire. Ce sont les règles
   de firestore.rules qui protègent les fiches. */
window.LAPSE_CLOUD = {
  config: {
    apiKey: "AIzaSyAAqaqJ5rkynDN62igcE73WpgUxQuzbLz4",
    authDomain: "lapse-8daad.firebaseapp.com",
    projectId: "lapse-8daad",
    appId: "1:644443613744:web:6588bf2dee76c05b641bf5"
  },
  // Le programme d'envoi des rappels (serveur/worker.js), et sa clé publique.
  push: {
    url: "https://lapse-rappels.lapse-rappels-app.workers.dev",
    cle: "BI1ZjZLo0pfL6HHamc5GMXMjgrxrflxGCpfjCUNxa5Of9TgH2ZeaCN9oGoxfMleFZVKSyiq8YOmgkksbEOucV1w"
  }
};
