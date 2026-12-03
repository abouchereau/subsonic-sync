# SubsonicSync — cahier des charges et feuille de route

Document de référence du projet. Il consigne le périmètre prévu, l'état des fonctionnalités et les décisions qui restent à prendre. Mettre à jour les cases au fil du développement et noter les changements de périmètre dans l'historique.

## Objectif

Application de bureau Linux permettant de parcourir une bibliothèque Subsonic et, à terme, de sélectionner des albums à copier vers un lecteur MP3 ou une carte SD. Les fichiers audio sont copiés dans leur format d'origine, sans conversion.

## Choix retenus

- Serveur musical : Subsonic.
- Bibliothèque : formats audio mixtes (MP3, FLAC, AAC, etc.).
- Synchronisation : sélection manuelle des albums.
- Destination : lecteur MP3 générique ou carte SD.
- Transfert : copie sans conversion.
- Plateforme de départ : application de bureau Linux avec Electron et Node.js.

## État actuel

La V1 est publiée sous le tag `v1`. Le premier jalon V2 permet de sélectionner un dossier local et d'en analyser le contenu en lecture seule. La liste ci-dessous suit l'état du code du projet et doit être ajustée à chaque évolution.

## V1 — Explorer la bibliothèque Subsonic

### Périmètre

- [x] Configurer l'adresse du serveur, le nom d'utilisateur et le mot de passe.
- [x] Tester la connexion au serveur.
- [x] Récupérer et afficher les albums et leurs pochettes.
- [x] Parcourir les albums et consulter leur détail et leur liste de morceaux.
- [x] Rechercher artistes, albums et titres.
- [x] Afficher les erreurs de connexion.
- [x] Effectuer les appels Subsonic dans le processus principal Electron.
- [x] Enregistrer les identifiants dans un fichier local chiffré avec AES-256-GCM, sans dépendre du trousseau Electron.
- [ ] Vérifier la V1 avec le serveur Subsonic réel et consigner les problèmes rencontrés.

### Hors périmètre

- Analyse de la carte SD ou du lecteur.
- Copie et suppression de fichiers.

## V2 — Analyser le support et synchroniser

- [x] Permettre de choisir manuellement le dossier du lecteur ou de la carte SD.
- [x] Afficher le chemin du dossier choisi.
- [x] Analyser récursivement les dossiers choisis en lecture seule.
- [x] Analyser automatiquement le dossier mémorisé au démarrage et chaque nouveau dossier choisi.
- [x] Afficher les dossiers contenant des fichiers audio pris en charge et leur nombre de pistes.
- [x] Détecter les supports amovibles montés au démarrage et pendant l'exécution, puis permettre de les utiliser comme destination.
- [x] Repérer les albums déjà présents par correspondance normalisée artiste / album lorsque l'arborescence le permet.
- [x] Permettre la sélection et la désélection manuelles des albums dans la bibliothèque.
- [x] Calculer la taille estimée des albums sélectionnés à partir des pistes Subsonic.
- [x] Comparer la taille sélectionnée à l'espace libre du support.
- [x] Afficher l'espace total, occupé et libre du support avec une jauge.
- [x] Copier les fichiers dans leur format d'origine, sans conversion.
- [x] Préserver l'organisation artiste / album / morceaux.
- [x] Détecter les albums déjà présents et les ignorer sans écraser de fichiers.
- [x] Afficher la progression, les erreurs et le résultat du transfert.
- [x] Rafraîchir l'inventaire local après une copie.

## V3 — Gérer les albums du support

- [ ] Permettre la suppression manuelle d'un album depuis l'application.
- [ ] Demander confirmation avant toute suppression.
- [ ] Limiter la suppression au dossier de l'album choisi.
- [ ] Actualiser l'inventaire après suppression.
- [ ] Afficher la taille des albums et l'espace libre du support.
- [ ] Gérer les pochettes selon l'ordre de priorité défini ci-dessous.

### Règles des pochettes

1. Utiliser `cover.jpg` présent dans le dossier de l'album, s'il existe.
2. Sinon, chercher une pochette intégrée dans les fichiers audio, en essayant les morceaux jusqu'à en trouver une.
3. Sinon, récupérer la pochette depuis Subsonic.

Ne conserver qu'une pochette par album lors de l'extraction. Ne jamais modifier les fichiers audio.

## Décisions à préciser

- [ ] Nom définitif de l'application et du dépôt (SubsonicBridge, SubSync et d'autres noms ont été proposés).
- [ ] Choisir si la destination est toujours un dossier choisi manuellement ou si la détection automatique est requise dès la V2.
- [x] Politique de doublons : ignorer tout album déjà présent, sans écrasement.
- [ ] Confirmer que `cover.jpg` doit être copié sur le support et préciser les lecteurs cibles à prendre en compte.
- [x] Définir si les chemins de destination et les paramètres de serveur doivent être conservés entre les sessions.
- [x] Si une piste échoue pendant la copie, supprimer le dossier temporaire de l'album incomplet et signaler l'erreur.
- [ ] Préciser le comportement si le support est retiré ou si l'application s'arrête pendant un transfert.

## Historique

- Première version du document : synthèse de la conversation de cadrage et de l'état du projet.
- Reconnexion locale : stockage chiffré autonome ajouté pour éviter la dépendance au trousseau système.
- Copie V2 : transfert des pistes Subsonic au format d'origine, dossiers temporaires par album et détection des albums déjà présents.
