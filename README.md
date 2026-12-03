# SubsonicSync

**SubsonicSync télécharge des albums depuis un serveur Subsonic et les copie sur un support amovible**, comme une clé USB, une carte SD ou un lecteur MP3. Les fichiers audio sont copiés dans leur format d'origine, sans transcodage, pour pouvoir ensuite écouter sa musique sans connexion au serveur.

L'application se connecte à votre serveur Subsonic, affiche sa bibliothèque et permet de rechercher puis sélectionner les albums à transférer. Elle analyse également le support choisi pour repérer les albums déjà présents et l'espace disponible. Les albums déjà détectés sont ignorés et aucun fichier audio n'est supprimé. Il est aussi possible de compléter les pochettes d'albums.

## Aperçu de l'application

La bibliothèque permet de parcourir et sélectionner les albums du serveur :

![Bibliothèque SubsonicSync](captures/bibliotheque.png)

La vue du support local affiche les supports détectés, l'espace disponible et les albums présents :

![Support local dans SubsonicSync](captures/support.png)

## Version et système pris en charge

La version actuelle est **1.0.0**. Les mentions V1, V2 et V3 correspondaient à des étapes de développement ; elles ne désignent pas des versions de l'application à installer.

SubsonicSync fonctionne actuellement sous **Linux**. Le support de Windows pourra être étudié plus tard.

## Installation

### AppImage (recommandé)

Téléchargez la dernière AppImage depuis la [page des versions de SubsonicSync](https://github.com/abouchereau/subsonic-sync/releases/latest), rendez le fichier exécutable si nécessaire, puis lancez-le. Vous pouvez aussi le faire depuis un terminal :

```bash
chmod +x SubsonicSync-*.AppImage
./SubsonicSync-*.AppImage
```

### Depuis Git

Il faut Node.js 20 ou plus récent et npm. Clonez le dépôt, installez les dépendances et démarrez l'application :

```bash
git clone https://github.com/abouchereau/subsonic-sync.git
cd subsonic-sync
npm ci
npm start
```

Pour construire une AppImage Linux x64 depuis les sources :

```bash
npm run build:linux
```

Le fichier généré se trouve dans `dist/`.

## Connexion au serveur

Dans l'application, saisissez l'URL de base du serveur (par exemple `https://musique.exemple.fr`), votre nom d'utilisateur et votre mot de passe. Si Subsonic est installé dans un sous-chemin, indiquez l'URL complète, par exemple `https://exemple.fr/subsonic`.

Après une connexion réussie, les paramètres sont enregistrés chiffrés et restaurés au prochain lancement. Utilisez de préférence HTTPS lorsque le serveur est accessible sur un réseau.

## Transférer des albums

1. Connectez-vous au serveur Subsonic et parcourez ou recherchez les albums.
2. Choisissez le dossier du support amovible comme destination.
3. Sélectionnez les albums à copier et vérifiez l'espace disponible.
4. Lancez la copie et suivez sa progression et les éventuelles erreurs.

La copie est effectuée album par album dans un dossier temporaire, renommé à la fin du transfert. Si l'application est arrêtée brutalement pendant une copie, ce dossier temporaire peut rester sur le support ; il n'est pas repris automatiquement au lancement suivant.

Dans l'inventaire du support, vous pouvez sélectionner des albums et choisir **Compléter les pochettes**. L'application conserve un `cover.jpg` existant ; sinon, elle cherche une image intégrée aux pistes puis, si nécessaire, récupère la pochette depuis Subsonic quand le serveur est connecté et que l'album correspondant est chargé. Les fichiers audio ne sont pas modifiés. Cette fonction nécessite FFmpeg pour extraire ou convertir les images.

## Trier l'ordre des fichiers sur un support FAT

Dans la section **Support local**, le bouton **Trier l'ordre de lecture du support** trie les entrées FAT/exFAT du dossier de destination. L'opération démonte temporairement la partition, lance le helper protégé par PolicyKit, puis tente de la remonter. Les commandes et sorties requises sont `fatsort`, `pkexec`, `udisksctl`, `findmnt` et un agent PolicyKit. La configuration facultative du helper sans mot de passe est expliquée dans [docs/tri-fat-sans-mot-de-passe.md](docs/tri-fat-sans-mot-de-passe.md).

## Sécurité et limites

- Les identifiants sont chiffrés avec AES-256-GCM dans `server-credentials.json`. La clé est stockée séparément avec des permissions limitées au compte courant. Cette protection évite la lecture directe du fichier, mais ne protège pas contre un programme ayant déjà accès aux fichiers de ce compte.
- Les appels Subsonic sont effectués dans le processus principal Electron ; l'interface n'a accès ni au mot de passe ni à Node.js.
- L'analyse locale du support reste en lecture seule. La copie concerne uniquement les albums sélectionnés ; les albums déjà présents sont ignorés et aucun fichier n'est supprimé. La complétion des pochettes écrit uniquement un fichier `cover.jpg` dans chaque album sélectionné.
- Le serveur doit autoriser les connexions depuis la machine Linux.

## Dépannage

- Vérifiez que l'URL est celle du service Subsonic, sans `/rest` final.
- Vérifiez que l'API est activée côté serveur et que les identifiants fonctionnent.
- Si le certificat HTTPS du serveur est invalide, corrigez-le côté serveur plutôt que de désactiver la validation TLS.
