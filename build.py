#!/usr/bin/env python3
"""Reconstruit index.html à partir de artifact/page.html.

   python3 build.py

La page publiée sur claude.ai n'a pas d'enveloppe HTML : claude.ai l'ajoute.
Pour GitHub Pages, on la pose ici, avec les deux scripts qui remplacent le
runtime de claude.ai — le stockage local et la lecture des tickets.
"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))

HEAD = """<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="description" content="Lapse suit les dates qui coûtent de l'argent quand on les oublie : fin de garantie, renouvellement d'abonnement, péremption, entretien.">
<meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0D0D0E" media="(prefers-color-scheme: dark)">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Lapse">
<meta name="format-detection" content="telephone=no">
<meta property="og:title" content="Lapse">
<meta property="og:description" content="Les dates qui coûtent de l'argent quand on les oublie.">
<meta property="og:type" content="website">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" type="image/svg+xml" href="icon.svg">
<link rel="icon" type="image/png" sizes="192x192" href="icon-192.png">
<link rel="apple-touch-icon" href="icon-180.png">
<style>
/* Remise à zéro identique à celle que claude.ai ajoute autour de la page publiée,
   pour que l'app rende pixel pour pixel la même chose dans les deux mondes. */
:root{color-scheme:light;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}
html{scroll-padding-top:env(safe-area-inset-top,0px)}
body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}
img{max-width:100%}
[hidden]:not([hidden=until-found i]){display:none!important}
</style>
</head>
<body>
"""

# Après l'écran de démarrage, avant l'application : il s'affiche ainsi sans attendre les scripts.
SCRIPTS = """<!-- La lecture des tickets : OCR du navigateur, puis l'analyseur de tickets français. -->
<script src="photo-ticket.js"></script>
<script src="scan-local.js"></script>
<!-- Le stockage : localStorage et IndexedDB, sous l'interface du runtime d'artifact.
     Doit être chargé avant l'application, qui appelle window.claude.use() au démarrage. -->
<script src="runtime-local.js"></script>
<!-- Le compte en ligne (Firebase) : prend la place du compte d'appareil quand il est configuré. -->
<script src="compte-config.js"></script>
<script src="runtime-online.js"></script>
"""

TAIL = "</body>\n</html>\n"

if __name__ == "__main__":
    with open(os.path.join(HERE, "artifact", "page.html"), encoding="utf-8") as f:
        page = f.read()
    if not page.endswith("\n"):
        page += "\n"
    start = page.index("<!-- demarrage")
    end = page.index("<!-- /demarrage -->\n") + len("<!-- /demarrage -->\n")
    page = page[start:end] + SCRIPTS + page[:start] + page[end:]
    with open(os.path.join(HERE, "index.html"), "w", encoding="utf-8") as f:
        f.write(HEAD + page + TAIL)
    print("index.html reconstruit (%d lignes)" % (HEAD + page + TAIL).count("\n"))
