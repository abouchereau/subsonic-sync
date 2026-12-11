const { app, BrowserWindow, dialog, ipcMain, Menu } = require("electron");
const path = require("node:path");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const execFileAsync = promisify(execFile);

let mainWindow;
let session = null;
let destinationDirectory = null;
let copyInProgress = false;
let deletionInProgress = false;
let coverInProgress = false;
let fatSortInProgress = false;
const audioExtensions = new Set([".aac", ".aif", ".aiff", ".alac", ".ape", ".flac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".wma"]);

const credentialsPath = () => path.join(app.getPath("userData"), "server-credentials.json");
const credentialsKeyPath = () => path.join(app.getPath("userData"), "server-credentials.key");
const destinationPath = () => path.join(app.getPath("userData"), "local-support.json");

function emitFatSortOutput(text) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("device:fat-sort-output", text);
}

function runStreamingCommand(command, args, timeout, onChunk) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let sentCharacters = 0;
    let forceTimer;
    const maxOutputCharacters = 2 * 1024 * 1024;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      forceTimer = setTimeout(() => child.kill("SIGKILL"), 3000);
      forceTimer.unref();
    }, timeout);
    const finish = (error, code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else if (timedOut) {
        const timeoutError = new Error("Délai dépassé pendant l'exécution de la commande.");
        timeoutError.stdout = stdout;
        timeoutError.stderr = stderr;
        reject(timeoutError);
      } else if (code !== 0) {
        const commandError = new Error(`La commande s'est terminée avec le code ${code ?? signal ?? "inconnu"}.`);
        commandError.stdout = stdout;
        commandError.stderr = stderr;
        reject(commandError);
      } else resolve({ stdout, stderr });
    };
    const forward = (stream, chunk) => {
      if (stream === "stdout" && stdout.length < maxOutputCharacters) stdout += chunk.slice(0, maxOutputCharacters - stdout.length);
      else if (stream === "stderr" && stderr.length < maxOutputCharacters) stderr += chunk.slice(0, maxOutputCharacters - stderr.length);
      const remaining = maxOutputCharacters - sentCharacters;
      if (remaining <= 0) return;
      const visibleChunk = chunk.slice(0, remaining);
      sentCharacters += visibleChunk.length;
      onChunk(stream, visibleChunk);
      if (visibleChunk.length < chunk.length && sentCharacters === maxOutputCharacters) {
        onChunk("stderr", "\n[sortie tronquée après 2 Mio]\n");
        sentCharacters++;
      }
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => forward("stdout", chunk));
    child.stderr.on("data", chunk => forward("stderr", chunk));
    child.once("error", error => finish(error));
    child.once("close", (code, signal) => finish(null, code, signal));
  });
}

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
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Attendez la fin de l'opération en cours avant de changer de serveur.");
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
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Attendez la fin de l'opération en cours avant de changer de serveur.");
  session = null;
  return true;
});

ipcMain.handle("device:choose-directory", async () => {
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Attendez la fin de l'opération en cours avant de changer de support.");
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
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Attendez la fin de l'opération en cours avant de changer de support.");
  const supports = await listRemovableSupports();
  const selected = supports.find(support => support.path === mountPath);
  if (!selected) throw new Error("Ce support amovible n'est plus monté ou n'a pas été détecté.");
  destinationDirectory = selected.path;
  await saveDestinationDirectory(destinationDirectory);
  return destinationDirectory;
});

ipcMain.handle("device:sort-fat", async () => {
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) {
    throw new Error("Une opération sur le support est déjà en cours.");
  }
  if (process.platform !== "linux") throw new Error("Le tri FAT est disponible uniquement sous Linux.");
  if (!destinationDirectory) throw new Error("Choisissez d'abord le dossier du lecteur ou de la carte SD.");

  // Resolve the actual mounted partition containing the selected directory. Never accept a device path from the renderer.
  const resolvedDirectory = await fs.realpath(destinationDirectory);
  const { stdout } = await execFileAsync("findmnt", ["--json", "--target", resolvedDirectory, "--output", "SOURCE,TARGET,FSTYPE"], {
    encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024
  });
  const mount = JSON.parse(stdout).filesystems?.[0];
  const device = String(mount?.source || "");
  const mountPoint = String(mount?.target || "");
  const filesystem = String(mount?.fstype || "").toLowerCase();
  if (!device.startsWith("/dev/") || !mountPoint || !(resolvedDirectory === mountPoint || resolvedDirectory.startsWith(mountPoint === "/" ? "/" : `${mountPoint}/`))) {
    throw new Error("Impossible d'identifier de façon sûre la partition du dossier sélectionné.");
  }
  if (!["vfat", "fat", "msdos", "exfat"].includes(filesystem)) {
    throw new Error(`Le système de fichiers ${filesystem || "inconnu"} n'est pas pris en charge par FATSort.`);
  }

  fatSortInProgress = true;
  let unmounted = false;
  let errorMessage = "";
  const output = [];
  const run = (label, command, args, timeout) => {
    const heading = `$ ${label}\n`;
    output.push(heading);
    emitFatSortOutput(heading);
    return runStreamingCommand(command, args, timeout, (stream, chunk) => {
      const visibleChunk = stream === "stderr" ? `[stderr] ${chunk}` : chunk;
      output.push(visibleChunk);
      emitFatSortOutput(visibleChunk);
    });
  };
  const recordFailure = error => {
    const details = `\n[erreur] ${error.message || "Erreur de commande."}\n`;
    output.push(details);
    emitFatSortOutput(details);
  };
  try {
    await run(`udisksctl unmount ${device}`, "udisksctl", ["unmount", "--block-device", device], 120000);
    unmounted = true;
    // pkexec lets PolicyKit request an administrator credential; no sudo rule or shell is involved.
    try {
      await run(`pkexec /usr/local/libexec/subsonicsync-fatsort-helper ${device}`, "pkexec", ["/usr/local/libexec/subsonicsync-fatsort-helper", device], 10 * 60 * 1000);
    } catch (error) {
      recordFailure(error);
      errorMessage = error.message || "FATSort a échoué.";
    }
  } catch (error) {
    recordFailure(error);
    errorMessage = error.message || "Le démontage du support a échoué.";
  } finally {
    if (unmounted) {
      try {
        await run(`udisksctl mount ${device}`, "udisksctl", ["mount", "--block-device", device], 120000);
      } catch (mountError) {
        const detail = mountError.stderr?.trim() || mountError.message;
        recordFailure(mountError);
        errorMessage = [errorMessage, `Le remontage automatique a échoué : ${detail}`].filter(Boolean).join(" ");
      }
    }
    fatSortInProgress = false;
  }
  return {
    sorted: !errorMessage,
    error: errorMessage,
    output: output.join("\n\n") || "Aucune sortie console reçue.",
    filesystem,
    mountPoint
  };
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
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Attendez la fin de l'opération en cours avant d'analyser le support.");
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
    const directFiles = entries.filter(entry => entry.isFile());
    const sizeBytes = (await Promise.all(directFiles.map(entry =>
      fs.stat(path.join(current.absolutePath, entry.name)).then(stats => Number(stats.size))
    ))).reduce((total, size) => total + size, 0);

    if (tracks.length) {
      albumFolders.push({
        name: path.basename(current.absolutePath),
        relativePath: current.relativePath || ".",
        trackCount: tracks.length,
        sizeBytes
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

ipcMain.handle("device:delete-album", async (_event, rawRelativePath) => {
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Une opération sur le support est déjà en cours.");
  const rootDirectory = destinationDirectory;
  if (!rootDirectory) throw new Error("Choisissez d'abord le dossier du lecteur ou de la carte SD.");
  const relativePath = String(rawRelativePath || "");
  if (!relativePath || path.isAbsolute(relativePath)) throw new Error("Chemin d'album invalide.");
  const parts = relativePath.split(/[\\/]/);
  if (parts.some(part => !part || part === "." || part === "..")) throw new Error("Chemin d'album invalide.");

  deletionInProgress = true;
  try {
    const rootRealPath = await fs.realpath(rootDirectory);
    let currentPath = rootRealPath;
    for (const part of parts) {
      currentPath = path.join(currentPath, part);
      const currentStat = await fs.lstat(currentPath);
      if (currentStat.isSymbolicLink() || !currentStat.isDirectory()) {
        throw new Error("Le chemin de l'album n'est plus valide.");
      }
    }
    const relativeFromRoot = path.relative(rootRealPath, currentPath);
    if (!relativeFromRoot || relativeFromRoot === ".." || relativeFromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeFromRoot)) {
      throw new Error("La suppression du dossier racine est interdite.");
    }
    const entries = await fs.readdir(currentPath, { withFileTypes: true });
    if (!entries.some(entry => entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase()))) {
      throw new Error("Ce dossier ne contient plus de fichier audio.");
    }
    await fs.rm(currentPath, { recursive: true, force: false });
    return { deleted: true, relativePath };
  } finally {
    deletionInProgress = false;
  }
});

ipcMain.handle("device:delete-albums", async (_event, rawRelativePaths) => {
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Une opération sur le support est déjà en cours.");
  const rootDirectory = destinationDirectory;
  if (!rootDirectory) throw new Error("Choisissez d'abord le dossier du lecteur ou de la carte SD.");
  const requested = Array.isArray(rawRelativePaths) ? rawRelativePaths.slice(0, 500) : [];
  const relativePaths = [...new Set(requested.map(value => String(value || "")))];
  if (!relativePaths.length) throw new Error("Sélectionnez au moins un album à supprimer.");

  deletionInProgress = true;
  try {
    const rootRealPath = await fs.realpath(rootDirectory);
    const targets = [];
    for (const relativePath of relativePaths) {
      if (!relativePath || path.isAbsolute(relativePath)) throw new Error("Chemin d'album invalide.");
      const parts = relativePath.split(/[\\/]/);
      if (parts.some(part => !part || part === "." || part === "..")) throw new Error("Chemin d'album invalide.");
      let currentPath = rootRealPath;
      for (const part of parts) {
        currentPath = path.join(currentPath, part);
        const currentStat = await fs.lstat(currentPath);
        if (currentStat.isSymbolicLink() || !currentStat.isDirectory()) throw new Error("Le chemin de l'album n'est plus valide.");
      }
      const relativeFromRoot = path.relative(rootRealPath, currentPath);
      if (!relativeFromRoot || relativeFromRoot === ".." || relativeFromRoot.startsWith(".." + path.sep) || path.isAbsolute(relativeFromRoot)) {
        throw new Error("La suppression du dossier racine est interdite.");
      }
      const entries = await fs.readdir(currentPath, { withFileTypes: true });
      if (!entries.some(entry => entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase()))) {
        throw new Error("Ce dossier ne contient plus de fichier audio.");
      }
      targets.push({ relativePath, absolutePath: currentPath });
    }
    targets.sort((a, b) => b.absolutePath.length - a.absolutePath.length);
    for (const target of targets) await fs.rm(target.absolutePath, { recursive: true, force: false });
    return { deletedCount: targets.length, relativePaths: targets.map(target => target.relativePath) };
  } finally {
    deletionInProgress = false;
  }
});

ipcMain.handle("device:complete-covers", async (_event, rawAlbums) => {
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Une opération sur le support est déjà en cours.");
  if (!destinationDirectory) throw new Error("Choisissez d'abord le dossier du lecteur ou de la carte SD.");
  const requested = Array.isArray(rawAlbums) ? rawAlbums.slice(0, 500) : [];
  if (!requested.length) throw new Error("Sélectionnez au moins un album.");
  coverInProgress = true;
  try {
    const rootRealPath = await fs.realpath(destinationDirectory);
    const results = [];
    for (let itemIndex = 0; itemIndex < requested.length; itemIndex++) {
      const item = requested[itemIndex];
      const relativePath = String(item?.relativePath || "");
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("device:cover-progress", {
          index: itemIndex + 1,
          count: requested.length,
          relativePath
        });
      }
      try {
        if (!relativePath || path.isAbsolute(relativePath)) throw new Error("Chemin d'album invalide.");
        const parts = relativePath.split(/[\\/]/);
        if (parts.some(part => !part || part === "." || part === "..")) throw new Error("Chemin d'album invalide.");
        let albumDirectory = rootRealPath;
        for (const part of parts) {
          albumDirectory = path.join(albumDirectory, part);
          const stats = await fs.lstat(albumDirectory);
          if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error("Le chemin de l'album n'est plus valide.");
        }
        const relativeFromRoot = path.relative(rootRealPath, albumDirectory);
        if (!relativeFromRoot || relativeFromRoot === ".." || relativeFromRoot.startsWith(".." + path.sep) || path.isAbsolute(relativeFromRoot)) {
          throw new Error("Le dossier racine ne peut pas contenir une pochette d'album.");
        }
        const coverPath = path.join(albumDirectory, "cover.jpg");
        try {
          const coverStats = await fs.lstat(coverPath);
          if (!coverStats.isSymbolicLink() && coverStats.isFile()) {
            results.push({ relativePath, status: "existing" });
            continue;
          }
          throw new Error("Un élément nommé cover.jpg existe déjà et ne peut pas être remplacé.");
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        const entries = await fs.readdir(albumDirectory, { withFileTypes: true });
        const tracks = entries.filter(entry => entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase()));
        if (!tracks.length) throw new Error("Aucune piste audio trouvée dans ce dossier.");
        let extracted = false;
        for (const track of tracks) {
          const temporaryPath = path.join(albumDirectory, ".subsonicsync-cover-" + crypto.randomUUID() + ".jpg");
          try {
            await execFileAsync("ffmpeg", ["-y", "-v", "error", "-i", path.join(albumDirectory, track.name), "-map", "0:v:0", "-frames:v", "1", "-q:v", "2", temporaryPath], {
              encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024
            });
            const outputStats = await fs.stat(temporaryPath);
            if (outputStats.size > 0) {
              await fs.rename(temporaryPath, coverPath);
              results.push({ relativePath, status: "embedded" });
              extracted = true;
              break;
            }
          } catch {
            // Try the next track; many audio files have no embedded picture.
          } finally {
            await fs.rm(temporaryPath, { force: true }).catch(() => {});
          }
        }
        if (extracted) continue;
        const coverId = String(item?.subsonicCoverId || "");
        if (!session || !coverId) {
          results.push({ relativePath, status: "missing" });
          continue;
        }
        try {
          const coverUrl = apiUrl("getCoverArt", { id: coverId, size: "800" });
          const response = await fetch(coverUrl, { signal: AbortSignal.timeout(20000) });
          const contentType = response.headers.get("content-type") || "";
          if (!response.ok || !contentType.startsWith("image/")) throw new Error("Pochette Subsonic indisponible.");
          const imageBuffer = Buffer.from(await response.arrayBuffer());
          if (!imageBuffer.length) throw new Error("Pochette Subsonic vide.");
          if (contentType.toLowerCase().includes("jpeg") || contentType.toLowerCase().includes("jpg")) {
            const outputPath = path.join(albumDirectory, ".subsonicsync-cover-" + crypto.randomUUID() + ".jpg");
            try {
              await fs.writeFile(outputPath, imageBuffer, { flag: "wx", mode: 0o644 });
              await fs.rename(outputPath, coverPath);
            } finally {
              await fs.rm(outputPath, { force: true }).catch(() => {});
            }
          } else {
            const inputPath = path.join(albumDirectory, ".subsonicsync-cover-" + crypto.randomUUID() + ".input");
            const outputPath = path.join(albumDirectory, ".subsonicsync-cover-" + crypto.randomUUID() + ".jpg");
            try {
              await fs.writeFile(inputPath, imageBuffer, { flag: "wx", mode: 0o600 });
              await execFileAsync("ffmpeg", ["-y", "-v", "error", "-i", inputPath, "-frames:v", "1", "-q:v", "2", outputPath], {
                encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024
              });
              if ((await fs.stat(outputPath)).size === 0) throw new Error("Conversion de la pochette impossible.");
              await fs.rename(outputPath, coverPath);
            } finally {
              await fs.rm(inputPath, { force: true }).catch(() => {});
              await fs.rm(outputPath, { force: true }).catch(() => {});
            }
          }
          results.push({ relativePath, status: "subsonic" });
        } catch (error) {
          results.push({ relativePath, status: "error", message: error.message });
        }
      } catch (error) {
        results.push({ relativePath, status: "error", message: error.message });
      }
    }
    return { results };
  } finally {
    coverInProgress = false;
  }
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
  const result = { albumsCopied: 0, albumsSkipped: 0, filesCopied: 0, filesSkipped: 0, duplicateSongsSkipped: 0, errors: [] };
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
    const rawSongs = Array.isArray(detail.song) ? detail.song : (detail.song ? [detail.song] : []);
    const seenSongIds = new Set();
    const songs = rawSongs.filter(song => {
      if (!song || song.id == null) return true;
      const id = String(song.id);
      if (seenSongIds.has(id)) return false;
      seenSongIds.add(id);
      return true;
    });
    const duplicateSongCount = rawSongs.length - songs.length;
    result.duplicateSongsSkipped += duplicateSongCount;
    if (duplicateSongCount) {
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "info", message: `${duplicateSongCount} entrée${duplicateSongCount === 1 ? " répétée" : "s répétées"} avec le même identifiant Subsonic ignorée${duplicateSongCount === 1 ? "" : "s"}.` });
    }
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
      emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, stage: "error", message: "Chemin d'album invalide." });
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
    const usedFileNames = new Set();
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
      const baseFileName = `${String(discNumber).padStart(2, "0")}-${String(trackNumber).padStart(2, "0")} - ${safePathSegment(song.title, `Piste ${trackNumber}`)}`;
      let fileName = `${baseFileName}.${extension}`;
      const fileNameKey = value => value.normalize("NFD").toLocaleLowerCase("fr");
      let collisionIndex = 2;
      while (usedFileNames.has(fileNameKey(fileName))) {
        fileName = `${baseFileName} (${collisionIndex++}).${extension}`;
      }
      const hadNameCollision = fileName !== `${baseFileName}.${extension}`;
      usedFileNames.add(fileNameKey(fileName));
      if (hadNameCollision) {
        emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, songIndex, songCount: songs.length, trackName: song.title || fileName, stage: "info", message: `Nom de fichier déjà utilisé ; cette piste sera enregistrée sous « ${fileName} ».` });
      }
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
        emitCopyProgress({ albumIndex, albumCount: albums.length, albumName, songIndex, songCount: songs.length, trackName: song.title || fileName, stage: "error", message: error.message });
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
  if (copyInProgress || deletionInProgress || coverInProgress || fatSortInProgress) throw new Error("Une opération sur le support est déjà en cours.");
  copyInProgress = true;
  try {
    return await copySelectedAlbums(rawAlbums);
  } finally {
    copyInProgress = false;
  }
});
