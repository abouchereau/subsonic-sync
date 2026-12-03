# SubsonicSync V3

Application Linux de bureau Electron pour explorer une bibliothèque Subsonic.

## Prérequis
- Node.js 20 LTS ou plus récent (requis pour construire l’AppImage)
- npm
- Un serveur Subsonic accessible depuis la machine

## Installation et lancement

Depuis le dossier du projet :

```bash
npm install
npm start
```

## Construire et publier une AppImage

Le build Linux génère une AppImage x64 dans `dist/` :

```bash
npm ci
npm run build:linux
```

Le script vérifie que Node.js 20 ou plus récent est utilisé. Si `node --version` affiche une version antérieure, basculer vers Node.js 20 LTS puis réinstaller les dépendances avec `npm ci` avant de lancer le build. Le build ne publie pas lui-même sur GitHub ; le workflow de release s’en charge après la génération de l’AppImage.

Pour publier une version sur GitHub, pousser un tag de version, par exemple :

```bash
git tag v1.0.0
git push origin v1.0.0
```

Le workflow GitHub Actions construit alors l’AppImage et la joint à une Release portant ce tag. Le résultat est téléchargeable dans **Releases** sur la page GitHub du dépôt. Le premier lancement peut nécessiter de rendre le fichier téléchargé exécutable depuis les propriétés du fichier, ou avec `chmod +x SubsonicSync-*.AppImage` dans un terminal.

## Connexion
Dans l'application, saisir l'URL de base du serveur (par exemple `https://musique.exemple.fr`), le nom d'utilisateur et le mot de passe.

Si Subsonic est installé dans un sous-chemin, saisir l'URL complète de ce sous-chemin, par exemple `https://exemple.fr/subsonic`.

## Fonctionnalités
- Test de connexion via `ping`
- Récupération paginée de tous les albums avec `getAlbumList2`
- Recherche locale des artistes et albums présents dans la bibliothèque chargée
- Affichage des pochettes via `getCoverArt`
- Détail d'un album et liste de ses morceaux

## Synchronisation V2
- Sélection manuelle du dossier du lecteur ou de la carte SD
- Analyse automatique au démarrage et au changement de dossier
- Détection des supports amovibles montés au démarrage et en cours d'exécution
- Analyse récursive des dossiers contenant des fichiers audio
- Affichage des chemins détectés et du nombre de pistes
- Repérage indicatif des albums déjà présents par artiste et titre d'album
- Sélection individuelle des albums, filtre de sélection et estimation de leur taille
- Comparaison de la sélection avec l'espace disponible
- Affichage de l'espace total, occupé et libre avec une jauge
- Copie des albums absents au format d'origine, sans écraser les albums détectés
- Affichage de la progression, des erreurs et de l'inventaire actualisé après copie
- Tri alphabétique de l'ordre des entrées FAT depuis la section Support local, via FATSort et PolicyKit

La copie est effectuée album par album dans un dossier temporaire, renommé à la fin du transfert. Si l'application est arrêtée brutalement pendant une copie, ce dossier temporaire peut rester sur le support ; il n'est pas repris automatiquement au lancement suivant.

Dans la section « Support local », le bouton vert « Trier l’ordre de lecture du support » devient actif dès qu'un dossier de destination est choisi. Il démonte temporairement la partition FAT/exFAT sélectionnée, lance le helper protégé par PolicyKit, puis tente de la remonter. La sortie standard et les erreurs des commandes s’affichent en direct et défilent automatiquement. `fatsort`, `pkexec`, `udisksctl`, `findmnt` et un agent PolicyKit doivent être disponibles. L’installation unique du helper sans mot de passe est décrite dans [docs/tri-fat-sans-mot-de-passe.md](docs/tri-fat-sans-mot-de-passe.md), également résumée dans l’aide de l’application.

## Pochettes V3

Dans l'inventaire du support, sélectionner un ou plusieurs albums puis choisir « Compléter les pochettes ». L'application conserve un `cover.jpg` existant ; sinon, elle cherche une image intégrée aux pistes et, à défaut, récupère la pochette Subsonic quand l'album correspondant est chargé et que le serveur est connecté. Une seule image est enregistrée par album sous `cover.jpg`. Les fichiers audio ne sont jamais modifiés. L'extraction intégrée et la conversion des images Subsonic nécessitent FFmpeg installé sur le système.

## Sécurité et limites
- Après une connexion réussie, les paramètres sont enregistrés dans `server-credentials.json`, chiffrés avec AES-256-GCM, puis restaurés automatiquement au prochain lancement. La clé aléatoire est stockée séparément avec des permissions limitées au compte courant, sans dépendre du trousseau système.
- Cette protection est destinée à éviter la lecture directe du fichier d'identifiants. Elle ne protège pas contre un programme ayant déjà accès aux fichiers du compte utilisateur.
- Les appels Subsonic sont effectués dans le processus principal Electron. Le renderer n'a pas accès au mot de passe ni à Node.js.
- Utiliser de préférence HTTPS lorsque le serveur est accessible sur un réseau.
- L'analyse locale reste en lecture seule. La copie ne s'applique qu'aux albums sélectionnés ; les albums déjà présents sont ignorés et aucun fichier n'est supprimé. La complétion des pochettes écrit uniquement un fichier `cover.jpg` dans chaque album sélectionné. Les pistes utilisent l'endpoint Subsonic `download`, qui renvoie les données originales sans transcodage.
- Les polices variables Manrope et DM Sans sont intégrées localement avec leurs licences SIL OFL ; l'interface ne dépend pas de Google Fonts au démarrage.
- Les pochettes se chargent à mesure qu'elles approchent de l'écran, avec un maximum de quatre requêtes simultanées.
- Le serveur doit autoriser les connexions depuis la machine Linux.

## Dépannage
- Vérifier que l'URL est l'URL de base du service Subsonic, sans `/rest` final.
- Vérifier que l'API est activée côté serveur et que les identifiants fonctionnent.
- Si le certificat HTTPS du serveur est invalide, corriger le certificat côté serveur plutôt que de désactiver la validation TLS.
