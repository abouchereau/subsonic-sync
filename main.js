const { app, BrowserWindow, ipcMain, safeStorage } = require("electron");
const path = require("node:path");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");

let mainWindow;
let session = null;

const credentialsPath = () => path.join(app.getPath("userData"), "server-credentials.json");

async function saveCredentials(credentials) {
  if (!safeStorage.isEncryptionAvailable()) return;
  const backend = safeStorage.getSelectedStorageBackend?.();
  if (backend === "basic_text") return;
  const encrypted = safeStorage.encryptString(JSON.stringify(credentials)).toString("base64");
  await fs.writeFile(credentialsPath(), JSON.stringify({ encrypted }), { mode: 0o600 });
  await fs.chmod(credentialsPath(), 0o600);
}

async function readCredentials() {
  if (!safeStorage.isEncryptionAvailable()) return null;
  const backend = safeStorage.getSelectedStorageBackend?.();
  if (backend === "basic_text") return null;
  try {
    const saved = JSON.parse(await fs.readFile(credentialsPath(), "utf8"));
    return JSON.parse(safeStorage.decryptString(Buffer.from(saved.encrypted, "base64")));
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
    try { await saveCredentials(session); } catch { /* Connection remains usable if local storage is unavailable. */ }
    return { connected: true, version: result.serverVersion || "Subsonic", server: parsed.host };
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
    title: "MusicSync",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, "src", "index.html"));
}

app.whenReady().then(() => {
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
  const response = await fetch(apiUrl(endpoint, params), {
    signal: AbortSignal.timeout(30000)
  });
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
  session = null;
  return true;
});
