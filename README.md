# MusicSync V1

Application Linux de bureau Electron pour explorer une bibliothèque Subsonic.

## Prérequis
- Node.js 20 LTS (Node.js 18+ peut fonctionner)
- npm
- Un serveur Subsonic accessible depuis la machine

## Installation et lancement

Depuis le dossier `musicsync-v1` :

```bash
npm install
npm start
```

## Connexion
Dans l'application, saisir l'URL de base du serveur (par exemple `https://musique.exemple.fr`), le nom d'utilisateur et le mot de passe.

Si Subsonic est installé dans un sous-chemin, saisir l'URL complète de ce sous-chemin, par exemple `https://exemple.fr/subsonic`.

## Fonctionnalités V1
- Test de connexion via `ping`
- Récupération paginée de tous les albums avec `getAlbumList2`
- Recherche artiste/album locale et recherche des titres via `search3`
- Affichage des pochettes via `getCoverArt`
- Détail d'un album et liste de ses morceaux

## Sécurité et limites
- Après une connexion réussie, les identifiants sont enregistrés chiffrés via le stockage sécurisé du système et restaurés automatiquement au prochain lancement. Si ce stockage sécurisé n'est pas disponible, ils ne sont pas enregistrés.
- Les appels Subsonic sont effectués dans le processus principal Electron. Le renderer n'a pas accès au mot de passe ni à Node.js.
- Utiliser de préférence HTTPS lorsque le serveur est accessible sur un réseau.
- Cette V1 n'analyse pas encore la carte SD et ne copie/supprime aucun fichier.
- Le chargement initial de toutes les pochettes peut prendre un peu de temps sur une très grande bibliothèque.
- Le serveur doit autoriser les connexions depuis la machine Linux.

## Dépannage
- Vérifier que l'URL est l'URL de base du service Subsonic, sans `/rest` final.
- Vérifier que l'API est activée côté serveur et que les identifiants fonctionnent.
- Si le certificat HTTPS du serveur est invalide, corriger le certificat côté serveur plutôt que de désactiver la validation TLS.
