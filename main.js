const { app, BrowserWindow, dialog, ipcMain, Menu } = require("electron");
const path = require("node:path");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const execFileAsync = promisify(execFile);

let mainWindow;
let session = null;
let destinationDirectory = null;
let copyInProgress = false;
const audioExtensions = new Set([".aac", ".aif", ".aiff", ".alac", ".ape", ".flac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".wma"]);

const credentialsPath = () => path.join(app.getPath("userData"), "server-credentials.json");
const credentialsKeyPath = () => path.join(app.getPath("userData"), "server-credentials.key");
const destinationPath = () => path.join(app.getPath("userData"), "local-support.json");

async function saveDestinationDirectory(directory) {
  const userDataDirectory = app.getPath("userData");
  await fs.mkdir(userDataDirectory, { recursive: true, mode: 0o700 });
  await fs.writeFile(destinationPath(), JSON.stringify({ directory }), { mode: 0o600 });
}

async function restoreDestinationDirectory() {
  try {
    const saved = JSON.parse(await fs.readFile(destinationPath(), "utf8"));
    destinationDirectory = typeof saved.directory === "string" && saved.directory ? saved.directory : null;
  } catch {
    destinationDirectory = null;
  }
  return destinationDirectory;
}

async function getCredentialsKey(createIfMissing) {
  const directory = app.getPath("userData");
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700);

  try {
    const key = await fs.readFile(credentialsKeyPath());
    if (key.length !== 32) throw new Error("La clé locale des identifiants est invalide.");
    return key;
  } catch (error) {
    if (error.code !== "ENOENT" || !createIfMissing) throw error;
  }

  const key = crypto.randomBytes(32);
  try {
    await fs.writeFile(credentialsKeyPath(), key, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existingKey = await fs.readFile(credentialsKeyPath());
    if (existingKey.length !== 32) throw new Error("La clé locale des identifiants est invalide.");
    return existingKey;
  }
  await fs.chmod(credentialsKeyPath(), 0o600);
  return key;
}

async function writePrivateFile(filePath, contents) {
  const temporaryPath = `${filePath}.tmp`;
  await fs.writeFile(temporaryPath, contents, { mode: 0o600 });
  await fs.chmod(temporaryPath, 0o600);
  await fs.rename(temporaryPath, filePath);
  await fs.chmod(filePath, 0o600);
}

async function saveCredentials(credentials) {
  const key = await getCredentialsKey(true);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), "utf8"), cipher.final()]);
  const saved = {
    version: 1,
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64")
  };
  await writePrivateFile(credentialsPath(), JSON.stringify(saved));
}

async function readCredentials() {
  try {
    const [key, savedText] = await Promise.all([
      getCredentialsKey(false),
      fs.readFile(credentialsPath(), "utf8")
    ]);
    const saved = JSON.parse(savedText);
    if (saved.version !== 1 || saved.algorithm !== "aes-256-gcm") return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(saved.iv, "base64"));
    decipher.setAuthTag(Buffer.from(saved.authTag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(saved.ciphertext, "base64")),
      decipher.final()
    ]).toString("utf8");
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

async function connect(credentials) {
  const rawUrl = String(credentials.url || "").trim().replace(/\/+$/, "");
  const username = String(credentials.username || "").trim();
  const password = String(credentials.password || "");
  if (!rawUrl || !username || !password) {
    throw new Error("Adresse du serveur, utilisateur et mot de passe sont obligatoires.");
  }
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw new Error("Adresse du serveur invalide."); }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("L'adresse doit commencer par http:// ou https://.");
  }
  session = { url: rawUrl, username, password };
  try {
    const result = await apiJson("ping");
    let credentialsSaved = false;
    try { await saveCredentials(session); credentialsSaved = true; } catch { /* Connection remains usable if local storage is unavailable. */ }
    return { connected: true, version: result.serverVersion || "Subsonic", server: parsed.host, credentialsSaved };
  } catch (error) {
    session = null;
    throw error;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1050,
    minHeight: 700,
    backgroundColor: "#101116",
    title: "SubsonicSync",
    icon: path.join(__dirname, "src", "favicon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.removeMenu();

  mainWindow.loadFile(path.join(__dirname, "src", "index.html"));
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

function makeAuth() {
  const salt = crypto.randomBytes(16).toString("hex");
  const token = crypto.createHash("md5")
    .update(session.password + salt, "utf8")
    .digest("hex");
  return { salt, token };
}

function apiUrl(endpoint, params = {}) {
  const { salt, token } = makeAuth();
  const url = new URL(`${session.url}/rest/${endpoint}.view`);
  const query = {
    u: session.username,
    t: token,
    s: salt,
    v: "1.16.1",
    c: "MusicSync",
    f: "json",
    ...params
  };
  url.search = new URLSearchParams(query).toString();
  return url;
}

async function apiJson(endpoint, params = {}) {
  if (!session) throw new Error("Aucune connexion Subsonic active.");
  const url = apiUrl(endpoint, params);
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  } catch (error) {
    let cause = error;
    for (let depth = 0; depth < 3 && cause.cause; depth++) cause = cause.cause;
    const detail = [cause.code, cause.message].filter(Boolean).join(" — ") || error.message;
    throw new Error(`Échec réseau vers ${url.host} : ${detail}`);
  }
  if (!response.ok) throw new Error(`Erreur HTTP ${response.status}`);
  const payload = await response.json();
  const result = payload["subsonic-response"];
  if (!result) throw new Error("Réponse Subsonic invalide.");
  if (result.status !== "ok") {
    const err = result.error || {};
    throw new Error(err.message || `Erreur Subsonic ${err.code || ""}`.trim());
  }
  return result;
}

ipcMain.handle("subsonic:connect", async (_event, credentials) => {
  if (copyInProgress) throw new Error("Attendez la fin de la copie avant de changer de serveur.");
  return connect(credentials);
});

ipcMain.handle("subsonic:restore", async () => {
  const credentials = await readCredentials();
  if (!credentials) return null;
  try {
    return await connect(credentials);
  } catch {
    return null;
  }
});

ipcMain.handle("subsonic:albums", async () => {
  const all = [];
  const pageSize = 500;
  let offset = 0;

  while (true) {
    const result = await apiJson("getAlbumList2", {
      type: "alphabeticalByName",
      size: String(pageSize),
      offset: String(offset)
    });
    const raw = result.albumList2?.album || [];
    const page = Array.isArray(raw) ? raw : [raw];
    all.push(...page);
    if (page.length < pageSize) break;
    offset += page.length;
  }
  return all;
});

ipcMain.handle("subsonic:search", async (_event, query) => {
  const q = String(query || "").trim();
  if (!q) return { albumIds: [], songAlbumIds: [] };
  const result = await apiJson("search3", {
    query: q,
    songCount: "100",
    albumCount: "100",
    artistCount: "0"
  });
  const albums = result.searchResult3?.album || [];
  const songs = result.searchResult3?.song || [];
  return {
    albumIds: (Array.isArray(albums) ? albums : [albums]).filter(Boolean).map(x => String(x.id)),
    songAlbumIds: (Array.isArray(songs) ? songs : [songs]).filter(Boolean)
      .map(x => String(x.albumId || "")).filter(Boolean)
  };
});

ipcMain.handle("subsonic:album", async (_event, id) => {
  const result = await apiJson("getAlbum", { id: String(id) });
  return result.album;
});

ipcMain.handle("subsonic:cover", async (_event, coverId, size = 320) => {
  if (!coverId) return null;
  const url = apiUrl("getCoverArt", { id: String(coverId), size: String(size) });
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) return null;
  const contentType = response.headers.get("content-type") || "image/jpeg";
  if (!contentType.startsWith("image/")) return null;
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) return null;
  return `data:${contentType};base64,${buffer.toString("base64")}`;
});

ipcMain.handle("subsonic:disconnect", async () => {
  if (copyInProgress) throw new Error("Attendez la fin de la copie avant de changer de serveur.");
  session = null;
  return true;
});

ipcMain.handle("device:choose-directory", async () => {
  if (copyInProgress) throw new Error("Attendez la fin de la copie avant de changer de support.");
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choisir le dossier du lecteur ou de la carte SD",
    defaultPath: destinationDirectory || undefined,
    properties: ["openDirectory", "dontAddToRecent"]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  destinationDirectory = result.filePaths[0];
  await saveDestinationDirectory(destinationDirectory);
  return destinationDirectory;
});

ipcMain.handle("device:get-directory", restoreDestinationDirectory);

async function listRemovableSupports() {
  const { stdout } = await execFileAsync("lsblk", [
    "--json", "--paths", "--tree", "--output", "NAME,PATH,RM,TYPE,TRAN,FSTYPE,LABEL,MOUNTPOINTS"
  ], { encoding: "utf8", timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
  const devices = JSON.parse(stdout).blockdevices || [];
  const supports = [];
  const visit = async (device, parentIsRemovable = false) => {
    const removableFlag = device.rm === true || device.rm === 1 || ["1", "true"].includes(String(device.rm).toLowerCase());
    let isSdCard = false;
    if (String(device.type || "").toLowerCase() === "disk" && String(device.tran || "").toLowerCase() === "mmc") {
      const deviceName = path.basename(device.path || device.name || "");
      if (/^mmcblk\d+$/.test(deviceName)) {
        try {
          const mediaType = await fs.readFile(`/sys/class/block/${deviceName}/device/type`, "utf8");
          isSdCard = mediaType.trim().toUpperCase() === "SD";
        } catch { /* Older kernels may not expose the MMC type. */ }
      }
    }
    const isRemovable = parentIsRemovable || removableFlag || isSdCard || String(device.tran || "").toLowerCase() === "usb";
    const mountpoints = Array.isArray(device.mountpoints) ? device.mountpoints : [device.mountpoint];
    if (isRemovable && ["part", "disk"].includes(String(device.type || "").toLowerCase())) {
      for (const mount of mountpoints.filter(value => typeof value === "string" && value.startsWith("/"))) {
        supports.push({
          path: mount,
          device: device.path || device.name || "Support amovible",
          label: device.label || path.basename(mount) || "Support amovible",
          filesystem: device.fstype || ""
        });
      }
    }
    await Promise.all((device.children || []).map(child => visit(child, isRemovable)));
  };
  await Promise.all(devices.map(device => visit(device)));
  const uniqueSupports = [...new Map(supports.map(support => [support.path, support])).values()];
  return uniqueSupports.sort((a, b) => a.path.localeCompare(b.path, "fr", { sensitivity: "base" }));
}

ipcMain.handle("device:list-removable", listRemovableSupports);

ipcMain.handle("device:use-removable", async (_event, mountPath) => {
  if (copyInProgress) throw new Error("Attendez la fin de la copie avant de changer de support.");
  const supports = await listRemovableSupports();
  const selected = supports.find(support => support.path === mountPath);
  if (!selected) throw new Error("Ce support amovible n'est plus monté ou n'a pas été détecté.");
  destinationDirectory = selected.path;
  await saveDestinationDirectory(destinationDirectory);
  return destinationDirectory;
});

ipcMain.handle("device:get-space", async () => {
  const spaceDirectory = destinationDirectory;
  if (!spaceDirectory) return null;
  const stats = await fs.statfs(spaceDirectory);
  return {
    path: spaceDirectory,
    availableBytes: Number(stats.bavail) * Number(stats.bsize),
    freeBytes: Number(stats.bfree) * Number(stats.bsize),
    totalBytes: Number(stats.blocks) * Number(stats.bsize)
  };
});

ipcMain.handle("device:scan", async () => {
  if (copyInProgress) throw new Error("Attendez la fin de la copie avant d'analyser le support.");
  const scanDirectory = destinationDirectory;
  if (!scanDirectory) throw new Error("Choisissez d'abord le dossier du lecteur ou de la carte SD.");
  const root = await fs.stat(scanDirectory);
  if (!root.isDirectory()) throw new Error("Le dossier choisi n'est plus accessible.");

  const albumFolders = [];
  const directories = [{ absolutePath: scanDirectory, relativePath: "" }];
  let totalTracks = 0;

  while (directories.length) {
    const current = directories.pop();
    const entries = await fs.readdir(current.absolutePath, { withFileTypes: true });
    const tracks = entries.filter(entry => entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase()));

    if (tracks.length) {
      albumFolders.push({
        name: path.basename(current.absolutePath),
        relativePath: current.relativePath || ".",
        trackCount: tracks.length
      });
      totalTracks += tracks.length;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      directories.push({
        absolutePath: path.join(current.absolutePath, entry.name),
        relativePath: current.relativePath ? path.join(current.relativePath, entry.name) : entry.name
      });
    }
  }

  albumFolders.sort((a, b) => a.relativePath.localeCompare(b.relativePath, "fr", { sensitivity: "base" }));
  return { path: scanDirectory, albumFolders, totalTracks };
});

function normalizeAlbumKey(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("fr")
    .replace(/&/g, " et ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function safePathSegment(value, fallback) {
  const segment = String(value || "")
    .replace(/[\\/\0-\x1f<>:\"|?*]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 180);
  return segment && segment !== "." && segment !== ".." ? segment : fallback;
}

function emitCopyProgress(progress) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("device:copy-progress", progress);
  }
}

async function copySelectedAlbums(rawAlbums) {
  if (!session) throw new Error("Connectez-vous au serveur Subsonic avant de copier.");
  const targetDirectory = destinationDirectory;
  if (!targetDirectory) throw new Error("Choisissez d'abord le dossier du lecteur ou de la carte SD.");
  const requested = Array.isArray(rawAlbums) ? rawAlbums.slice(0, 500) : [];
  const albums = requested
    .filter(item => item && item.id != null)
    .map(item => ({ id: String(item.id), name: String(item.name || "Album sans titre"), artist: String(item.artist || "Artiste inconnu") }))
    .filter((item, index, list) => list.findIndex(candidate => candidate.id === item.id) === index);
  if (!albums.length) throw new Error("Sélectionnez au moins un album à copier.");

  const root = await fs.stat(targetDirectory);
  if (!root.isDirectory()) throw new Error("Le dossier choisi n'est plus accessible.");
  const available = await fs.statfs(targetDirectory);
  let availableBytes = Number(available.bavail) * Number(available.bsize);

  const existingFolders = [];
  const folders = [{ absolutePath: targetDirectory, relativePath: "" }];
  while (folders.length) {
    const current = folders.pop();
    const entries = await fs.readdir(current.absolutePath, { withFileTypes: true });
    const hasAudio = entries.some(entry => entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase()));
    const relativeParts = current.relativePath.split(path.sep).filter(Boolean);
    if (hasAudio && relativeParts.length >= 2) {
      existingFolders.push({
        key: `${normalizeAlbumKey(relativeParts[relativeParts.length - 2])}::${normalizeAlbumKey(path.basename(current.absolutePath))}`,
        path: current.absolutePath
      });
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      folders.push({
        absolutePath: path.join(current.absolutePath, entry.name),
        relativePath: current.relativePath ? path.join(current.relativePath, entry.name) : entry.name
      });
    }
  }
  const result = { albumsCopied: 0, albumsSkipped: 0, filesCopied: 0, filesSkipped: 0, errors: [] };
  for (let albumIndex = 0; albumIndex < albums.length; albumIndex++) {
    const requestedAlbum = albums[albumIndex];
    let detail;
    try {
      detail = (await apiJson("getAlbum", { id: requestedAlbum.id })).album;
      if (!detail) throw new Error("Le serveur n'a pas renvoyé les détails de l'album.");
    } catch (error) {
      result.errors.push({ album: requestedAlbum.name, message: error.message });
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName: requestedAlbum.name, stage: "error", message: error.message });
      continue;
    }
    const artist = detail.artist || requestedAlbum.artist;
    const albumName = detail.name || detail.title || requestedAlbum.name;
    const albumKey = `${normalizeAlbumKey(artist)}::${normalizeAlbumKey(albumName)}`;
    const existing = existingFolders.find(folder => folder.key === albumKey);
    const songs = Array.isArray(detail.song) ? detail.song : (detail.song ? [detail.song] : []);
    if (existing) {
      result.albumsSkipped++;
      result.filesSkipped += songs.length;
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "skipped", message: "Album déjà présent" });
      continue;
    }
    if (!songs.length) {
      result.errors.push({ album: albumName, message: "Aucune piste trouvée sur le serveur." });
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message: "Aucune piste trouvée sur le serveur." });
      continue;
    }
    const albumBytes = songs.reduce((sum, song) => sum + Math.max(0, Number(song.size) || 0), 0);
    if (albumBytes && albumBytes > availableBytes) {
      const message = `Espace insuffisant pour cet album (${Math.ceil(albumBytes / 1024 ** 2)} Mo estimés).`;
      result.errors.push({ album: albumName, message });
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message });
      continue;
    }

    const artistDirectory = path.join(targetDirectory, safePathSegment(artist, "Artiste inconnu"));
    const finalDirectory = path.join(artistDirectory, safePathSegment(albumName, "Album sans titre"));
    const stagingDirectory = path.join(artistDirectory, `.subsonicsync-${crypto.randomUUID()}.tmp`);
    const relativeFinal = path.relative(targetDirectory, finalDirectory);
    if (path.isAbsolute(relativeFinal) || relativeFinal === ".." || relativeFinal.startsWith(`..${path.sep}`)) {
      result.errors.push({ album: albumName, message: "Chemin d'album invalide." });
      continue;
    }
    let targetExists = false;
    try {
      await fs.lstat(finalDirectory);
      targetExists = true;
    } catch (error) {
      if (error.code !== "ENOENT") {
        result.errors.push({ album: albumName, message: `Impossible de vérifier le dossier cible : ${error.message}` });
        emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message: "Impossible de vérifier le dossier cible." });
        continue;
      }
    }
    if (targetExists) {
      result.errors.push({ album: albumName, message: "Un dossier portant déjà ce nom existe, mais ne contient pas de piste détectable." });
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message: "Le dossier cible existe déjà." });
      continue;
    }
    try {
      await fs.mkdir(artistDirectory, { recursive: true });
      await fs.mkdir(stagingDirectory, { recursive: false });
    } catch (error) {
      result.errors.push({ album: albumName, message: `Impossible de préparer le dossier cible : ${error.message}` });
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message: "Impossible de préparer le dossier cible." });
      continue;
    }
    let albumFailed = false;
    let albumFilesCopied = 0;
    let albumBytesCopied = 0;
    for (let songIndex = 0; songIndex < songs.length; songIndex++) {
      const song = songs[songIndex];
      const extension = String(song.suffix || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!song.id || !audioExtensions.has(`.${extension}`)) {
        const message = `Format ou identifiant de piste non pris en charge : ${song.title || "piste inconnue"}.`;
        result.errors.push({ album: albumName, track: song.title || "Piste inconnue", message });
        albumFailed = true;
        break;
      }
      const trackNumber = Number(song.track) || songIndex + 1;
      const discNumber = Number(song.discNumber) || 1;
      const fileName = `${String(discNumber).padStart(2, "0")}-${String(trackNumber).padStart(2, "0")} - ${safePathSegment(song.title, `Piste ${trackNumber}`)}.${extension}`;
      const outputPath = path.join(stagingDirectory, fileName);
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, songIndex, songCount: songs.length, trackName: song.title || fileName, stage: "copying" });
      let outputCreated = false;
      try {
        const response = await fetch(apiUrl("download", { id: String(song.id) }), { signal: AbortSignal.timeout(10 * 60 * 1000) });
        if (!response.ok) throw new Error(`Erreur HTTP ${response.status}`);
        const contentType = response.headers.get("content-type") || "";
        if (contentType.startsWith("text/") || contentType.includes("json") || contentType.includes("xml")) {
          throw new Error("Le serveur a renvoyé un message d'erreur au lieu du fichier audio.");
        }
        if (!response.body) throw new Error("Le serveur n'a renvoyé aucun contenu audio.");
        const outputHandle = await fs.open(outputPath, "wx");
        outputCreated = true;
        try {
          await pipeline(Readable.fromWeb(response.body), outputHandle.createWriteStream());
        } catch (error) {
          await outputHandle.close().catch(() => {});
          throw error;
        }
        result.filesCopied++;
        albumFilesCopied++;
        const songBytes = Number(song.size) || 0;
        albumBytesCopied += songBytes;
        availableBytes -= songBytes;
        emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, songIndex: songIndex + 1, songCount: songs.length, trackName: song.title || fileName, stage: "copied" });
      } catch (error) {
        if (outputCreated) await fs.rm(outputPath, { force: true }).catch(() => {});
        result.errors.push({ album: albumName, track: song.title || fileName, message: error.message });
        albumFailed = true;
        break;
      }
    }
    if (albumFailed) {
      result.filesCopied -= albumFilesCopied;
      availableBytes += albumBytesCopied;
      await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message: "Album annulé ; aucune piste partielle n'a été conservée." });
      continue;
    }
    try {
      try {
        await fs.lstat(finalDirectory);
        throw new Error("Un dossier portant déjà ce nom est apparu pendant la copie.");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await fs.rename(stagingDirectory, finalDirectory);
      existingFolders.push({ key: albumKey, path: finalDirectory });
      result.albumsCopied++;
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "album-copied" });
    } catch (error) {
      await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
      result.filesCopied -= songs.length;
      availableBytes += albumBytesCopied;
      result.errors.push({ album: albumName, message: `Impossible d'ajouter l'album au support : ${error.message}` });
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message: "Impossible d'ajouter l'album au support." });
    }
  }
  return result;
}

ipcMain.handle("device:copy-selected", async (_event, rawAlbums) => {
  if (copyInProgress) throw new Error("Une copie est déjà en cours.");
  copyInProgress = true;
  try {
    return await copySelectedAlbums(rawAlbums);
  } finally {
    copyInProgress = false;
  }
});
