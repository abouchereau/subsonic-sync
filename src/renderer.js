const $ = id => document.getElementById(id);
let albums = [];
let visibleAlbums = [];
let coverCache = new Map();
const selectedAlbumIds = new Set();
const albumSizeCache = new Map();
const albumSizeValues = new Map();
const albumSizeLoading = new Set();
const albumDetailCache = new Map();
let activeCoverLoads = 0;
const coverLoadQueue = [];
let activeAlbumSizeLoads = 0;
const albumSizeLoadQueue = [];
const coverElementAlbums = new WeakMap();
let sortMode = "random";
let connected = false;
let showSelectedOnly = false;
let localScanResult = null;
let localAlbumKeys = new Set();
let localComparableAlbumCount = 0;
let destinationSpace = null;
let destinationSelected = false;
let copyInProgress = false;
let deletionInProgress = false;
let coverOperationInProgress = false;
const selectedLocalAlbumPaths = new Set();
let destinationSelectionVersion = 0;
let removableSupports = [];
let removableSupportSignature = null;
let removableDetectionInProgress = false;

function setCopyStatus(message) {
  $("copy-status").textContent = message;
  $("device-copy-status").textContent = message;
}

async function refreshDestinationSpace() {
  const expectedPath = $("device-path").textContent;
  try {
    const space = await window.musicSync.getDestinationSpace();
    if (space?.path && expectedPath !== space.path) return;
    destinationSpace = space;
  } catch {
    if (expectedPath !== $("device-path").textContent) return;
    destinationSpace = null;
  }
  renderDestinationSpace();
  updateSelectionSummary();
}

function renderDestinationSpace() {
  const panel = $("device-storage");
  panel.classList.toggle("hidden", !destinationSelected);
  const total = Number(destinationSpace?.totalBytes);
  const free = Number(destinationSpace?.freeBytes);
  const valid = Number.isFinite(total) && total > 0 && Number.isFinite(free) && free >= 0;
  const track = $("device-space-track");
  if (!valid) {
    $("device-space-total").textContent = "Espace indisponible";
    $("device-space-usage").textContent = "";
    $("device-space-used").textContent = "—";
    $("device-space-free").textContent = "—";
    track.classList.add("hidden");
    track.setAttribute("aria-valuenow", "0");
    $("device-space-used-bar").style.width = "0%";
    return;
  }
  const used = Math.max(0, total - free);
  const percentage = Math.min(100, Math.round((used / total) * 100));
  $("device-space-total").textContent = `sur ${formatFileSize(total)}`;
  $("device-space-usage").textContent = `${percentage} % occupé`;
  $("device-space-used").textContent = formatFileSize(used);
  $("device-space-free").textContent = formatFileSize(free);
  track.classList.remove("hidden");
  track.setAttribute("aria-valuenow", String(percentage));
  $("device-space-used-bar").style.width = `${percentage}%`;
}

function destinationUsesSupport(mountPath) {
  const selectedPath = $("device-path").textContent.replace(/\/+$/, "");
  const normalizedMount = mountPath.replace(/\/+$/, "");
  return selectedPath === normalizedMount || selectedPath.startsWith(`${normalizedMount}/`);
}

function renderRemovableSupports(supports, errorMessage = "") {
  const signature = JSON.stringify({ supports, errorMessage });
  if (signature === removableSupportSignature) return;
  removableSupportSignature = signature;
  removableSupports = supports;
  const list = $("removable-support-list");
  list.replaceChildren();
  if (errorMessage) {
    const empty = document.createElement("div");
    empty.className = "device-empty";
    empty.textContent = `Détection indisponible : ${errorMessage}`;
    list.appendChild(empty);
    return;
  }
  if (!supports.length) {
    const empty = document.createElement("div");
    empty.className = "device-empty";
    empty.textContent = "Aucun support amovible monté détecté.";
    list.appendChild(empty);
    return;
  }
  supports.forEach(support => {
    const row = document.createElement("div");
    row.className = "removable-support-row";
    const details = document.createElement("div");
    details.className = "removable-support-details";
    const name = document.createElement("strong");
    name.textContent = support.label || "Support amovible";
    const path = document.createElement("span");
    path.textContent = [support.path, support.filesystem, support.device].filter(Boolean).join(" · ");
    details.append(name, path);
    const button = document.createElement("button");
    button.className = "sort-button removable-use-button";
    const inUse = destinationUsesSupport(support.path);
    button.textContent = inUse ? "Utilisé" : "Utiliser";
    button.disabled = inUse;
    button.addEventListener("click", async () => {
      button.disabled = true;
      $("removable-action-status").textContent = `Sélection de ${support.label}…`;
      try {
        const selectedPath = await window.musicSync.useRemovableSupport(support.path);
        await activateDestination(selectedPath);
        $("removable-action-status").textContent = `${support.label} sélectionné.`;
        refreshRemovableSupports();
      } catch (error) {
        $("removable-action-status").textContent = `Impossible d'utiliser ce support : ${error.message}`;
        button.disabled = false;
      }
    });
    row.append(details, button);
    list.appendChild(row);
  });
}

async function refreshRemovableSupports() {
  if (removableDetectionInProgress) return;
  removableDetectionInProgress = true;
  try {
    const supports = await window.musicSync.listRemovableSupports();
    renderRemovableSupports(supports, "");
    $("removable-refresh-status").textContent = `Actualisé à ${new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
  } catch (error) {
    renderRemovableSupports(removableSupports, error.message);
    $("removable-refresh-status").textContent = "Échec de la détection";
  } finally {
    removableDetectionInProgress = false;
  }
}

const startupSelectionVersion = destinationSelectionVersion;
window.musicSync.getDestination().then(directory => {
  if (destinationSelectionVersion !== startupSelectionVersion) return;
  if (!directory) return;
  destinationSelected = true;
  $("sort-fat-filesystem").disabled = false;
  const selectionVersion = ++destinationSelectionVersion;
  $("device-path").textContent = directory;
  removableSupportSignature = null;
  renderRemovableSupports(removableSupports);
  $("device-scan-status").textContent = "Dossier mémorisé — analyse automatique…";
  refreshDestinationSpace();
  analyzeDestination(selectionVersion);
}).catch(error => {
  $("device-scan-status").textContent = `Impossible de restaurer le dossier : ${error.message}`;
});
refreshRemovableSupports();
const removableDetectionTimer = setInterval(refreshRemovableSupports, 5000);
window.addEventListener("beforeunload", () => clearInterval(removableDetectionTimer));

const coverObserver = "IntersectionObserver" in window
  ? new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        coverObserver.unobserve(entry.target);
        loadCoverForElement(entry.target, coverElementAlbums.get(entry.target));
      });
    }, { rootMargin: "250px" })
  : null;

function setStatus(message, right = "") {
  $("status-message").textContent = message;
  $("status-right").textContent = right;
}
function showModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }

async function finishConnection(info) {
  connected = true;
  $("status-dot").classList.add("online");
  $("status-dot").title = "Serveur connecté";
  $("status-dot").setAttribute("aria-label", "Serveur connecté");
  closeModal("connect-modal");
  $("welcome-panel").classList.add("hidden");
  $("library-panel").classList.remove("hidden");
  setStatus("Connexion réussie", "Chargement de la bibliothèque…");
  await loadAlbums();
  if (info.credentialsSaved === false) {
    setStatus("Connexion réussie", "Paramètres non enregistrés — vérifiez les permissions du dossier utilisateur");
  }
}

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", () => closeModal(button.dataset.close));
});
$("connect-modal").addEventListener("click", e => {
  if (e.target.id === "connect-modal") closeModal("connect-modal");
});
$("settings-button").addEventListener("click", () => showModal("connect-modal"));
$("welcome-connect").addEventListener("click", () => showModal("connect-modal"));

$("connect-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = $("connect-submit");
  const error = $("form-error");
  error.classList.add("hidden");
  button.disabled = true;
  button.textContent = "Connexion en cours…";
  try {
    const info = await window.musicSync.connect({
      url: $("server-url").value,
      username: $("server-user").value,
      password: $("server-password").value
    });
    await finishConnection(info);
  } catch (err) {
    error.textContent = err.message || "Impossible de se connecter.";
    error.classList.remove("hidden");
  } finally {
    button.disabled = false;
    button.innerHTML = 'Se connecter <span>→</span>';
  }
});

window.musicSync.restore().then(info => {
  if (info) return finishConnection(info);
}).catch(() => {});

async function loadAlbums() {
  setStatus("Récupération des albums…", "Subsonic");
  $("album-grid").innerHTML = '<div class="loading">Chargement de votre collection…</div>';
  selectedAlbumIds.clear();
  albumSizeCache.clear();
  albumSizeValues.clear();
  albumSizeLoading.clear();
  albumDetailCache.clear();
  showSelectedOnly = false;
  updateSelectionSummary();
  try {
    albums = await window.musicSync.getAlbums();
    shuffleAlbums(albums);
    sortMode = "random";
    $("sort-button").innerHTML = 'Aléatoire <span>⌄</span>';
    $("album-count").textContent = albums.length.toLocaleString("fr-FR");
    $("results-label").textContent = `${albums.length.toLocaleString("fr-FR")} albums`;
    $("filter-label").textContent = "Toute la bibliothèque";
    renderAlbums();
    updateSelectionSummary();
    setStatus(`${albums.length.toLocaleString("fr-FR")} albums chargés`, "Serveur Subsonic connecté");
  } catch (err) {
    $("album-grid").innerHTML = "";
    setStatus("Erreur de chargement", err.message);
  }
}

function albumSortName(album) {
  return `${album.name || album.title || ""} ${album.artist || ""}`;
}
function shuffleAlbums(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}
function sortAlbums(mode) {
  sortMode = mode;
  if (mode === "alphabetical") {
    albums.sort((a, b) => albumSortName(a).localeCompare(albumSortName(b), "fr", { sensitivity: "base" }));
    $("sort-button").innerHTML = 'A → Z <span>⌄</span>';
  } else if (mode === "added") {
    albums.sort((a, b) => {
      const aDate = Date.parse(a.created || "") || 0;
      const bDate = Date.parse(b.created || "") || 0;
      return bDate - aDate || albumSortName(a).localeCompare(albumSortName(b), "fr", { sensitivity: "base" });
    });
    $("sort-button").innerHTML = 'Ajout récent <span>⌄</span>';
  } else {
    shuffleAlbums(albums);
    $("sort-button").innerHTML = 'Aléatoire <span>⌄</span>';
  }
  renderAlbums();
}
function currentFilteredAlbums() {
  let result = albums;
  const q = $("search-input").value.trim().toLocaleLowerCase("fr");
  if (q) result = result.filter(a =>
    (a.artist || "").toLocaleLowerCase("fr").includes(q) ||
    (a.name || a.title || "").toLocaleLowerCase("fr").includes(q)
  );
  if (showSelectedOnly) result = result.filter(album => selectedAlbumIds.has(String(album.id)));
  return result;
}

function normalizeAlbumKey(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("fr")
    .replace(/&/g, " et ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function indexLocalAlbums(result) {
  localAlbumKeys = new Set();
  localComparableAlbumCount = 0;
  for (const folder of result.albumFolders) {
    const parts = String(folder.relativePath || "").split(/[\\/]/).filter(Boolean);
    if (parts.length < 2) continue;
    const artist = normalizeAlbumKey(parts[parts.length - 2]);
    const album = normalizeAlbumKey(folder.name);
    if (!artist || !album) continue;
    localAlbumKeys.add(`${artist}::${album}`);
    localComparableAlbumCount++;
  }
}

function localPresence(album) {
  if (!localScanResult) return null;
  if (!localComparableAlbumCount) return { state: "unknown", label: "Présence à vérifier" };
  const key = `${normalizeAlbumKey(album.artist)}::${normalizeAlbumKey(album.name || album.title)}`;
  if (!album.artist || !normalizeAlbumKey(album.name || album.title)) {
    return { state: "unknown", label: "Présence à vérifier" };
  }
  return localAlbumKeys.has(key)
    ? { state: "present", label: "Déjà repéré" }
    : { state: "absent", label: "Pas de correspondance" };
}

function loadAlbumDetails(album) {
  const key = String(album.id);
  if (!albumDetailCache.has(key)) {
    const pending = window.musicSync.getAlbum(album.id).catch(error => {
      albumDetailCache.delete(key);
      throw error;
    });
    albumDetailCache.set(key, pending);
  }
  return albumDetailCache.get(key);
}

async function withAlbumSizeLoadLimit(load) {
  if (activeAlbumSizeLoads >= 2 || albumSizeLoadQueue.length) {
    await new Promise(resolve => albumSizeLoadQueue.push(resolve));
  } else {
    activeAlbumSizeLoads++;
  }
  try {
    return await load();
  } finally {
    const next = albumSizeLoadQueue.shift();
    if (next) next();
    else activeAlbumSizeLoads--;
  }
}

function loadAlbumSize(album) {
  const key = String(album.id);
  if (albumSizeCache.has(key)) return albumSizeCache.get(key);
  albumSizeLoading.add(key);
  const pending = withAlbumSizeLoadLimit(async () => {
    const detail = await loadAlbumDetails(album);
    const songs = Array.isArray(detail.song) ? detail.song : (detail.song ? [detail.song] : []);
    if (!songs.length || songs.some(song => song.size === undefined || song.size === null || !Number.isFinite(Number(song.size)))) {
      return null;
    }
    return songs.reduce((total, song) => total + Number(song.size), 0);
  }).catch(() => null).then(size => {
    albumSizeValues.set(key, size);
    albumSizeLoading.delete(key);
    updateSelectionSummary();
    return size;
  });
  albumSizeCache.set(key, pending);
  return pending;
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes)) return "inconnue";
  if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(1)} Go`;
  if (bytes >= 1024 ** 2) return `${(bytes / (1024 ** 2)).toFixed(0)} Mo`;
  return `${(bytes / 1024).toFixed(0)} Ko`;
}

function updateSelectionFilterButton() {
  const button = $("selected-filter-button");
  button.replaceChildren(document.createTextNode(showSelectedOnly ? "Toute la bibliothèque" : "Voir la sélection"));
  const count = document.createElement("span");
  count.id = "selected-filter-count";
  count.textContent = String(selectedAlbumIds.size);
  button.appendChild(count);
  button.classList.toggle("active", showSelectedOnly);
  button.setAttribute("aria-pressed", String(showSelectedOnly));
}

function updateSelectionSummary() {
  const selected = albums.filter(album => selectedAlbumIds.has(String(album.id)));
  const count = selected.length;
  const transferSelection = localScanResult
    ? selected.filter(album => localPresence(album)?.state !== "present")
    : selected;
  updateSelectionFilterButton();
  $("selection-summary").classList.toggle("hidden", count === 0);
  $("selection-count").textContent = `${count} album${count === 1 ? "" : "s"} sélectionné${count === 1 ? "" : "s"}`;

  const total = selected.reduce((sum, album) => sum + (albumSizeValues.get(String(album.id)) || 0), 0);
  const transferTotal = transferSelection.reduce((sum, album) => sum + (albumSizeValues.get(String(album.id)) || 0), 0);
  const pending = transferSelection.filter(album => albumSizeLoading.has(String(album.id))).length;
  const unknown = transferSelection.filter(album => !albumSizeLoading.has(String(album.id)) && (!albumSizeValues.has(String(album.id)) || albumSizeValues.get(String(album.id)) === null)).length;
  const transferSizesReady = transferSelection.every(album => albumSizeValues.has(String(album.id)) && albumSizeValues.get(String(album.id)) !== null);
  const hasKnownSize = selected.some(album => albumSizeValues.has(String(album.id)) && albumSizeValues.get(String(album.id)) !== null);
  const details = [];
  if (hasKnownSize) details.push(`Taille estimée : ${formatFileSize(total)}`);
  if (transferSelection.length && transferSelection.length !== selected.length) details.push(`À copier : ${formatFileSize(transferTotal)}`);
  if (pending) details.push(`calcul de ${pending} album${pending === 1 ? "" : "s"} en cours`);
  if (unknown) details.push(`taille inconnue pour ${unknown}`);
  $("selection-size").textContent = details.join(" · ") || "Calcul de la taille…";

  const comparison = $("space-comparison");
  comparison.classList.remove("space-ok", "space-over", "space-unknown");
  if (!transferSelection.length && localScanResult) {
    comparison.textContent = "Tous les albums sélectionnés sont déjà présents.";
    comparison.classList.add("space-ok");
  } else if (pending || unknown || !transferSizesReady) {
    comparison.textContent = "Comparaison disponible une fois le calcul terminé.";
    comparison.classList.add("space-unknown");
  } else if (!destinationSelected) {
    comparison.textContent = "Choisissez un support pour vérifier l’espace libre.";
    comparison.classList.add("space-unknown");
  } else if (!destinationSpace) {
    comparison.textContent = "Espace libre indisponible sur ce support.";
    comparison.classList.add("space-unknown");
  } else if (transferTotal <= destinationSpace.availableBytes) {
    comparison.textContent = `Espace libre : ${formatFileSize(destinationSpace.availableBytes)} — ${formatFileSize(destinationSpace.availableBytes - transferTotal)} resteront.`;
    comparison.classList.add("space-ok");
  } else {
    comparison.textContent = `Espace libre : ${formatFileSize(destinationSpace.availableBytes)} — il manque ${formatFileSize(transferTotal - destinationSpace.availableBytes)}.`;
    comparison.classList.add("space-over");
  }
  const copyButton = $("copy-selection-button");
  copyButton.disabled = copyInProgress || !connected || !localScanResult || !destinationSelected || !count || !transferSelection.length || pending > 0 || unknown > 0 || !transferSizesReady || Boolean(destinationSpace && transferTotal > destinationSpace.availableBytes);
  $("clear-selection").disabled = copyInProgress;
}

function toggleAlbumSelection(album) {
  if (copyInProgress) return;
  setCopyStatus("");
  const key = String(album.id);
  if (selectedAlbumIds.has(key)) {
    selectedAlbumIds.delete(key);
  } else {
    selectedAlbumIds.add(key);
    loadAlbumSize(album);
  }
  renderAlbums();
  updateSelectionSummary();
}

async function withCoverLoadLimit(load) {
  if (activeCoverLoads >= 4 || coverLoadQueue.length) {
    await new Promise(resolve => coverLoadQueue.push(resolve));
  } else {
    activeCoverLoads++;
  }
  try {
    return await load();
  } finally {
    const next = coverLoadQueue.shift();
    if (next) next();
    else activeCoverLoads--;
  }
}

function loadCover(album) {
  const key = String(album.id);
  if (coverCache.has(key)) return coverCache.get(key);
  const coverId = album.coverArt || album.id;
  const pending = withCoverLoadLimit(async () => {
    try {
      return await window.musicSync.getCover(coverId, 320) || "";
    } catch {
      return "";
    }
  });
  coverCache.set(key, pending);
  return pending;
}

function loadCoverForElement(cover, album) {
  if (!album) return;
  loadCover(album).then(src => {
    if (!src || !cover.isConnected) return;
    const img = document.createElement("img");
    img.alt = `Pochette de ${album.name || album.title || ""}`;
    img.src = src;
    cover.replaceChildren(img);
  });
}

function renderAlbums() {
  const grid = $("album-grid");
  const result = currentFilteredAlbums();
  visibleAlbums = result;
  $("results-label").textContent = `${result.length.toLocaleString("fr-FR")} album${result.length > 1 ? "s" : ""}`;
  grid.innerHTML = "";
  $("empty-state").classList.toggle("hidden", result.length !== 0);
  if (!result.length && showSelectedOnly) {
    $("empty-title").textContent = "Aucun album sélectionné";
    $("empty-copy").textContent = "Revenez à toute la bibliothèque pour choisir des albums.";
  } else {
    $("empty-title").textContent = "Aucun résultat";
    $("empty-copy").textContent = "Essayez un autre terme de recherche.";
  }
  if (!result.length) {
    updateSelectionSummary();
    return;
  }

  const fragment = document.createDocumentFragment();
  result.forEach(album => {
    const card = document.createElement("article");
    const isSelected = selectedAlbumIds.has(String(album.id));
    card.className = `album-card${isSelected ? " selected" : ""}`;
    const cover = document.createElement("div");
    cover.className = "cover-wrap";
    const presence = localPresence(album);
    const isCopied = presence?.state === "present";
    cover.classList.toggle("copied", isCopied);
    cover.setAttribute("role", "button");
    cover.setAttribute("tabindex", "0");
    cover.setAttribute("aria-label", `${isCopied ? "Album copié. " : ""}${isSelected ? "Retirer" : "Ajouter"} ${album.name || album.title || "cet album"} ${isSelected ? "de" : "à"} la sélection`);
    cover.setAttribute("aria-pressed", String(isSelected));
    cover.addEventListener("click", () => toggleAlbumSelection(album));
    cover.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleAlbumSelection(album);
      }
    });
    const placeholder = document.createElement("div");
    placeholder.className = "cover-placeholder";
    placeholder.textContent = "♫";
    cover.appendChild(placeholder);
    const info = document.createElement("div");
    info.className = "album-info";
    const title = document.createElement("div");
    title.className = "album-title";
    title.textContent = album.name || album.title || "Album sans titre";
    const artist = document.createElement("div");
    artist.className = "album-artist";
    artist.textContent = album.artist || "Artiste inconnu";
    const year = document.createElement("div");
    year.className = "album-year";
    year.textContent = [album.year, album.songCount ? `${album.songCount} titres` : ""].filter(Boolean).join(" · ");
    info.append(title, artist, year);
    card.append(cover, info);
    fragment.appendChild(card);
    coverElementAlbums.set(cover, album);
    if (coverObserver) coverObserver.observe(cover);
    else loadCoverForElement(cover, album);
  });
  grid.appendChild(fragment);
  updateSelectionSummary();
}

$("search-input").addEventListener("input", () => {
  const query = $("search-input").value.trim();
  if (!query) {
    renderAlbums();
    setStatus("Recherche effacée", "Bibliothèque Subsonic");
    return;
  }
  renderAlbums();
  setStatus(`Recherche : ${query}`, `${visibleAlbums.length} résultat(s)`);
});

$("nav-all").addEventListener("click", () => {
  $("nav-all").classList.add("active");
  $("nav-device").classList.remove("active");
  $("device-panel").classList.add("hidden");
  $("library-panel").classList.remove("hidden");
  $("search-box").classList.remove("hidden");
  $("page-title").textContent = "Tous les albums";
  renderAlbums();
});
$("nav-device").addEventListener("click", () => {
  $("nav-all").classList.remove("active");
  $("nav-device").classList.add("active");
  $("library-panel").classList.add("hidden");
  $("device-panel").classList.remove("hidden");
  $("search-box").classList.add("hidden");
  $("page-title").textContent = "Support local";
});

async function activateDestination(selectedPath) {
  destinationSelected = true;
  $("sort-fat-filesystem").disabled = false;
  selectedLocalAlbumPaths.clear();
  const selectionVersion = ++destinationSelectionVersion;
  setCopyStatus("");
  $("removable-action-status").textContent = "";
  localScanResult = null;
  indexLocalAlbums({ albumFolders: [] });
  $("device-path").textContent = selectedPath;
  $("device-results").classList.add("hidden");
  removableSupportSignature = null;
  renderRemovableSupports(removableSupports);
  await refreshDestinationSpace();
  if (albums.length) renderAlbums();
  await analyzeDestination(selectionVersion);
}

$("choose-device").addEventListener("click", async () => {
  const button = $("choose-device");
  button.disabled = true;
  try {
    const selectedPath = await window.musicSync.chooseDestination();
    if (!selectedPath) return;
    await activateDestination(selectedPath);
  } catch (err) {
    $("device-scan-status").textContent = `Impossible de choisir le dossier : ${err.message}`;
  } finally {
    button.disabled = false;
  }
});

$("fatsort-help-button").addEventListener("click", () => showModal("fatsort-help-modal"));

function renderDeviceScanResult(result) {
  localScanResult = result;
  const selectablePaths = new Set(result.albumFolders.filter(folder => folder.relativePath !== ".").map(folder => folder.relativePath));
  for (const selectedPath of selectedLocalAlbumPaths) {
    if (!selectablePaths.has(selectedPath)) selectedLocalAlbumPaths.delete(selectedPath);
  }
  indexLocalAlbums(result);
  const list = $("device-list");
  list.replaceChildren();
  $("device-path").textContent = result.path;
  $("device-result-count").textContent = `${result.albumFolders.length} dossier${result.albumFolders.length === 1 ? "" : "s"} contenant des fichiers audio`;
  $("device-track-count").textContent = `${result.totalTracks} fichier${result.totalTracks === 1 ? "" : "s"} audio`;
  if (!result.albumFolders.length) {
    const empty = document.createElement("div");
    empty.className = "device-empty";
    empty.textContent = "Aucun fichier audio pris en charge trouvé dans ce dossier.";
    list.appendChild(empty);
  } else {
    result.albumFolders.forEach(folder => {
      const row = document.createElement("div");
      row.className = "device-row";
      const details = document.createElement("div");
      details.className = "device-folder";
      const name = document.createElement("div");
      name.className = "device-folder-name";
      name.textContent = folder.name;
      const relativePath = document.createElement("div");
      relativePath.className = "device-folder-path";
      relativePath.textContent = folder.relativePath;
      const tracks = document.createElement("span");
      tracks.className = "device-folder-tracks";
      tracks.textContent = folder.trackCount + " titre" + (folder.trackCount === 1 ? "" : "s") + " · " + formatFileSize(Number(folder.sizeBytes) || 0);
      const checkbox = document.createElement("input");
      checkbox.className = "device-album-checkbox";
      checkbox.type = "checkbox";
      checkbox.checked = selectedLocalAlbumPaths.has(folder.relativePath);
      checkbox.disabled = copyInProgress || deletionInProgress || coverOperationInProgress || folder.relativePath === ".";
      if (folder.relativePath === ".") {
        checkbox.style.visibility = "hidden";
        checkbox.setAttribute("aria-hidden", "true");
      }
      checkbox.setAttribute("aria-label", "Sélectionner l’album " + folder.name);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedLocalAlbumPaths.add(folder.relativePath);
        else selectedLocalAlbumPaths.delete(folder.relativePath);
        updateDeviceSelectionActions();
      });
      details.append(name, relativePath);
      row.append(checkbox, details, tracks);
      list.appendChild(row);
    });
  }
  $("device-scan-status").textContent = "Analyse terminée";
  $("device-results").classList.remove("hidden");
  updateDeviceSelectionActions();
  if (albums.length) renderAlbums();
}

function updateDeviceSelectionActions() {
  const selectableCount = localScanResult?.albumFolders.filter(folder => folder.relativePath !== ".").length || 0;
  const selectedCount = selectedLocalAlbumPaths.size;
  const selectAllButton = $("select-all-device-albums");
  const deleteSelectedButton = $("delete-selected-device-albums");
  const addCoversButton = $("add-selected-covers");
  if (!selectAllButton || !deleteSelectedButton || !addCoversButton) return;
  selectAllButton.textContent = selectableCount > 0 && selectedCount === selectableCount ? "Tout désélectionner" : "Tout sélectionner";
  selectAllButton.disabled = !selectableCount || deletionInProgress || coverOperationInProgress;
  $("device-selection-count").textContent = String(selectedCount);
  deleteSelectedButton.disabled = !selectedCount || deletionInProgress || coverOperationInProgress;
  addCoversButton.disabled = !selectedCount || deletionInProgress || coverOperationInProgress || copyInProgress;
}

$("select-all-device-albums").addEventListener("click", () => {
  if (!localScanResult || deletionInProgress || coverOperationInProgress) return;
  const selectable = localScanResult.albumFolders.filter(folder => folder.relativePath !== ".");
  const allSelected = selectable.length > 0 && selectable.every(folder => selectedLocalAlbumPaths.has(folder.relativePath));
  selectedLocalAlbumPaths.clear();
  if (!allSelected) selectable.forEach(folder => selectedLocalAlbumPaths.add(folder.relativePath));
  renderDeviceScanResult(localScanResult);
});

async function deleteSelectedLocalAlbums() {
  if (copyInProgress || deletionInProgress) return;
  const selected = (localScanResult?.albumFolders || []).filter(folder => selectedLocalAlbumPaths.has(folder.relativePath));
  if (!selected.length) return;
  const names = selected.map(folder => "• " + folder.name + " — " + folder.relativePath).join("\n");
  const confirmed = window.confirm("Supprimer " + selected.length + " album" + (selected.length === 1 ? "" : "s") + " et tout leur contenu du support ?\n\n" + names + "\n\nCette action est irréversible.");
  if (!confirmed) return;
  deletionInProgress = true;
  updateDeviceSelectionActions();
  setCopyStatus("Suppression de " + selected.length + " albums…");
  renderDeviceScanResult(localScanResult);
  try {
    const result = await window.musicSync.deleteLocalAlbums(selected.map(folder => folder.relativePath));
    result.relativePaths.forEach(relativePath => selectedLocalAlbumPaths.delete(relativePath));
    const refreshed = await analyzeDestination();
    if (refreshed) {
      setCopyStatus(result.deletedCount + " album" + (result.deletedCount === 1 ? "" : "s") + " supprimé" + (result.deletedCount === 1 ? "" : "s") + ". Inventaire actualisé.");
      $("device-scan-status").textContent = "Inventaire actualisé après suppression";
    } else {
      setCopyStatus("Albums supprimés, mais l’inventaire n’a pas pu être actualisé.");
    }
  } catch (error) {
    setCopyStatus("Impossible de supprimer la sélection : " + error.message);
    await analyzeDestination();
  } finally {
    deletionInProgress = false;
    if (localScanResult) renderDeviceScanResult(localScanResult);
  }
}

$("delete-selected-device-albums").addEventListener("click", deleteSelectedLocalAlbums);


async function completeSelectedLocalCovers() {
  if (copyInProgress || deletionInProgress || coverOperationInProgress) return;
  const selected = (localScanResult?.albumFolders || []).filter(folder => selectedLocalAlbumPaths.has(folder.relativePath));
  if (!selected.length) return;
  const coverRequests = selected.map(folder => {
    const parts = folder.relativePath.split(/[\\/]/).filter(Boolean);
    const localKey = parts.length >= 2
      ? normalizeAlbumKey(parts[parts.length - 2]) + "::" + normalizeAlbumKey(folder.name)
      : "";
    const match = localKey ? albums.find(album =>
      normalizeAlbumKey(album.artist) + "::" + normalizeAlbumKey(album.name || album.title) === localKey
    ) : null;
    return { relativePath: folder.relativePath, subsonicCoverId: connected && match ? String(match.coverArt || match.id) : "" };
  });
  coverOperationInProgress = true;
  updateDeviceSelectionActions();
  setCopyStatus("Recherche des pochettes pour " + selected.length + " albums…");
  renderDeviceScanResult(localScanResult);
  try {
    const { results } = await window.musicSync.completeLocalAlbumCovers(coverRequests);
    const added = results.filter(result => ["embedded", "subsonic"].includes(result.status)).length;
    const existing = results.filter(result => result.status === "existing").length;
    const missing = results.filter(result => result.status === "missing").length;
    const errors = results.filter(result => result.status === "error");
    const sources = [];
    const embedded = results.filter(result => result.status === "embedded").length;
    const remote = results.filter(result => result.status === "subsonic").length;
    if (embedded) sources.push(embedded + " intégrée" + (embedded === 1 ? "" : "s"));
    if (remote) sources.push(remote + " Subsonic");
    const details = [added + " ajoutée" + (added === 1 ? "" : "s")];
    if (sources.length) details.push("dont " + sources.join(" et "));
    if (existing) details.push(existing + " déjà présente" + (existing === 1 ? "" : "s"));
    if (missing) details.push(missing + " introuvable" + (missing === 1 ? "" : "s"));
    if (errors.length) details.push(errors.length + " erreur" + (errors.length === 1 ? "" : "s"));
    setCopyStatus("Pochettes : " + details.join(" · ") + (errors[0]?.message ? " — " + errors[0].message : ""));
    await analyzeDestination();
  } catch (error) {
    setCopyStatus("Impossible de compléter les pochettes : " + error.message);
  } finally {
    coverOperationInProgress = false;
    if (localScanResult) renderDeviceScanResult(localScanResult);
  }
}

$("add-selected-covers").addEventListener("click", completeSelectedLocalCovers);

async function analyzeDestination(selectionVersion = destinationSelectionVersion) {
  if (!destinationSelected) return false;
  $("device-scan-status").textContent = "Analyse en cours…";
  $("device-results").classList.add("hidden");
  try {
    const result = await window.musicSync.scanDestination();
    if (selectionVersion !== destinationSelectionVersion) return false;
    renderDeviceScanResult(result);
    await refreshDestinationSpace();
    return true;
  } catch (err) {
    if (selectionVersion !== destinationSelectionVersion) return false;
    $("device-scan-status").textContent = `Échec de l'analyse : ${err.message}`;
    return false;
  }
}

function resetCopyLog() {
  $("copy-log").textContent = "";
  $("copy-log").classList.add("hidden");
  $("copy-log-toggle").classList.add("hidden");
  $("copy-log-toggle").textContent = "Afficher les logs de copie";
}
function appendCopyLog(message) {
  const log = $("copy-log");
  log.textContent += (log.textContent ? "\n" : "") + `[${new Date().toLocaleTimeString()}] ${message}`;
  $("copy-log-toggle").classList.remove("hidden");
  log.scrollTop = log.scrollHeight;
}
$("copy-log-toggle").addEventListener("click", () => {
  const log = $("copy-log");
  const visible = log.classList.toggle("hidden") === false;
  $("copy-log-toggle").textContent = visible ? "Masquer les logs de copie" : "Afficher les logs de copie";
});

function openCopyProgressModal(albumCount) {
  resetCopyLog();
  copyModalReturnFocus = document.activeElement;
  $("copy-progress-title").textContent = "Copie en cours";
  $("copy-progress-album-position").textContent = "Album 0 / " + albumCount;
  $("copy-progress-percent").textContent = "0 %";
  $("copy-progress-fill").style.width = "0%";
  $("copy-progress-track").setAttribute("aria-valuenow", "0");
  $("copy-progress-album-name").textContent = "Préparation…";
  $("copy-progress-track-name").textContent = "Préparation du transfert";
  $("copy-progress-stage").textContent = "Connexion au serveur…";
  $("copy-progress-modal").classList.remove("hidden");
  $("app-shell").inert = true;
  $("copy-progress-modal").querySelector("[role=dialog]").focus();
}

let lastCopyProgressPercent = 0;
let copyModalReturnFocus = null;
function updateCopyProgressModal(progress) {
  const albumCount = Math.max(1, Number(progress.albumCount) || 1);
  const albumNumber = Math.min(albumCount, (Number(progress.albumIndex) || 0) + 1);
  const songCount = Math.max(0, Number(progress.songCount) || 0);
  let albumFraction = 0;
  if (["album-copied", "skipped"].includes(progress.stage)) albumFraction = 1;
  else if (songCount > 0) {
    const completedSongs = progress.stage === "copied" ? Number(progress.songIndex) || 0 : Number(progress.songIndex) || 0;
    albumFraction = Math.min(1, Math.max(0, completedSongs / songCount));
  }
  const percent = Math.max(lastCopyProgressPercent, Math.round(((albumNumber - 1 + albumFraction) / albumCount) * 100));
  lastCopyProgressPercent = percent;
  $("copy-progress-album-position").textContent = "Album " + albumNumber + " / " + albumCount;
  $("copy-progress-percent").textContent = percent + " %";
  $("copy-progress-fill").style.width = percent + "%";
  $("copy-progress-track").setAttribute("aria-valuenow", String(percent));
  $("copy-progress-album-name").textContent = progress.albumName || "Album en cours";

  if (progress.stage === "copying") {
    $("copy-progress-track-name").textContent = "Piste " + ((Number(progress.songIndex) || 0) + 1) + " / " + songCount + " · " + (progress.trackName || "Transfert en cours");
    $("copy-progress-stage").textContent = "Téléchargement et écriture sur le support…";
    appendCopyLog(`${progress.albumName} · piste ${Number(progress.songIndex) + 1}/${songCount} : ${progress.trackName} — transfert démarré`);
  } else if (progress.stage === "copied") {
    $("copy-progress-track-name").textContent = "Piste transférée · " + (progress.trackName || "");
    $("copy-progress-stage").textContent = "Album en cours de transfert…";
    appendCopyLog(`${progress.albumName} · ${progress.trackName} — piste copiée`);
  } else if (progress.stage === "skipped") {
    $("copy-progress-track-name").textContent = "Aucune piste copiée";
    $("copy-progress-stage").textContent = "Cet album était déjà présent et a été ignoré.";
    appendCopyLog(`${progress.albumName} — ignoré : déjà présent`);
  } else if (progress.stage === "album-copied") {
    $("copy-progress-track-name").textContent = "Toutes les pistes ont été transférées";
    $("copy-progress-stage").textContent = "Album ajouté au support.";
    appendCopyLog(`${progress.albumName} — album copié`);
  } else if (progress.stage === "error") {
    $("copy-progress-track-name").textContent = progress.message || "Une erreur est survenue.";
    $("copy-progress-stage").textContent = "Échec sur cet album; le transfert continue.";
    appendCopyLog(`${progress.albumName}${progress.trackName ? ` · ${progress.trackName}` : ""} — ERREUR : ${progress.message || "Erreur inconnue"}`);
  } else if (progress.stage === "info") {
    appendCopyLog(`${progress.albumName} — INFO : ${progress.message}`);
  }
}

function completeCopyProgressModal(message) {
  lastCopyProgressPercent = 100;
  $("copy-progress-title").textContent = "Transfert terminé";
  $("copy-progress-percent").textContent = "100 %";
  $("copy-progress-fill").style.width = "100%";
  $("copy-progress-track").setAttribute("aria-valuenow", "100");
  $("copy-progress-track-name").textContent = "Vérification des fichiers sur le support";
  $("copy-progress-stage").textContent = message;
}

function closeCopyProgressModal() {
  $("copy-progress-modal").classList.add("hidden");
  $("app-shell").inert = false;
  if (copyModalReturnFocus?.isConnected) copyModalReturnFocus.focus();
  copyModalReturnFocus = null;
}

window.musicSync.onCopyProgress(progress => {
  updateCopyProgressModal(progress);
  const albumPosition = `${progress.albumIndex + 1}/${progress.albumCount}`;
  if (progress.stage === "copying") {
    setCopyStatus(`${albumPosition} · ${progress.albumName} — piste ${progress.songIndex + 1}/${progress.songCount} : ${progress.trackName}`);
  } else if (progress.stage === "skipped") {
    setCopyStatus(`${albumPosition} · ${progress.albumName} déjà présent — ignoré.`);
  } else if (progress.stage === "album-copied") {
    setCopyStatus(`${albumPosition} · ${progress.albumName} copié.`);
  } else if (progress.stage === "error") {
    setCopyStatus(`${albumPosition} · ${progress.albumName} : ${progress.message}`);
  }
});

window.musicSync.onCoverProgress(progress => {
  const albumName = String(progress.relativePath || "").split(/[\\/]/).filter(Boolean).pop() || "album";
  setCopyStatus("Pochette " + progress.index + "/" + progress.count + " · " + albumName);
});

$("copy-selection-button").addEventListener("click", async () => {
  if (!localScanResult || copyInProgress) return;
  const selected = albums.filter(album => selectedAlbumIds.has(String(album.id)));
  if (!selected.length) return;
  copyInProgress = true;
  lastCopyProgressPercent = 0;
  openCopyProgressModal(selected.length);
  setCopyStatus("Préparation de la copie…");
  updateSelectionSummary();
  try {
    const result = await window.musicSync.copySelected(selected.map(album => ({
      id: album.id,
      name: album.name || album.title,
      artist: album.artist
    })));
    const duplicateSummary = result.duplicateSongsSkipped ? ` · ${result.duplicateSongsSkipped} entrée${result.duplicateSongsSkipped === 1 ? " répétée" : "s répétées"} ignorée${result.duplicateSongsSkipped === 1 ? "" : "s"}` : "";
    const summary = `${result.albumsCopied} album${result.albumsCopied === 1 ? "" : "s"} copié${result.albumsCopied === 1 ? "" : "s"} · ${result.filesCopied} piste${result.filesCopied === 1 ? "" : "s"} transférée${result.filesCopied === 1 ? "" : "s"} · ${result.albumsSkipped} album${result.albumsSkipped === 1 ? "" : "s"} déjà présent${result.albumsSkipped === 1 ? "" : "s"}${duplicateSummary}`;
    const errorSummary = result.errors.length ? ` · ${result.errors.length} erreur${result.errors.length === 1 ? "" : "s"} : ${result.errors[0].message}` : "";
    completeCopyProgressModal("Actualisation de l’inventaire…");
    setCopyStatus(`${summary}${errorSummary}`);
    try {
      const refreshed = await analyzeDestination();
      if (refreshed) {
      $("device-scan-status").textContent = "Inventaire actualisé après la copie";
      } else {
        completeCopyProgressModal("Copie terminée, mais l’inventaire n’a pas pu être actualisé.");
        setCopyStatus(`${summary}${errorSummary} · Copie terminée, mais inventaire non actualisé.`);
      }
    } catch (error) {
      completeCopyProgressModal("Copie terminée, mais l’inventaire n’a pas pu être actualisé.");
      setCopyStatus(`${summary}${errorSummary} · Copie terminée, mais inventaire non actualisé : ${error.message}`);
    }
  } catch (error) {
    appendCopyLog(`Copie interrompue — ERREUR : ${error.message || "Erreur inattendue"}`);
    $("copy-progress-title").textContent = "Copie interrompue";
    $("copy-progress-track-name").textContent = error.message || "Erreur inattendue";
    $("copy-progress-stage").textContent = "Le transfert n’a pas pu aboutir.";
    setCopyStatus(`Échec de la copie : ${error.message}`);
  } finally {
    copyInProgress = false;
    updateSelectionSummary();
    closeCopyProgressModal();
  }
});

$("sort-fat-filesystem").addEventListener("click", async () => {
  if (!window.confirm("Le support sera démonté temporairement pour trier les entrées FAT par nom. Ne le retirez pas pendant l’opération. Continuer ?")) return;
  const button = $("sort-fat-filesystem");
  button.disabled = true;
  button.textContent = "Tri en cours…";
  $("fat-sort-output").classList.remove("hidden");
  $("fat-sort-output").textContent = "Sortie console :\n";
  $("fat-sort-output").scrollTop = $("fat-sort-output").scrollHeight;
  setCopyStatus("Démontage du support et tri FAT… Une demande d’authentification peut apparaître.");
  try {
    const result = await window.musicSync.sortFatFilesystem();
    if (result.sorted) {
      setCopyStatus("Tri terminé. Le support a été remonté.");
      await analyzeDestination();
    } else {
      setCopyStatus(`Tri impossible : ${result.error}`);
      if (!result.error.includes("remontage automatique a échoué")) {
        try { await analyzeDestination(); } catch { /* Report the FATSort failure in the console output. */ }
      }
    }
    refreshRemovableSupports();
  } catch (error) {
    $("fat-sort-output").classList.remove("hidden");
    $("fat-sort-output").textContent = error.message || "Erreur inattendue pendant l’identification du support.";
    setCopyStatus(`Tri impossible : ${error.message}`);
    refreshRemovableSupports();
    try { await analyzeDestination(); } catch { /* The mount may have failed; report the original error. */ }
  } finally {
    button.disabled = !destinationSelected;
    button.textContent = "Trier l’ordre de lecture du support";
  }
});

window.musicSync.onFatSortOutput(text => {
  const output = $("fat-sort-output");
  output.classList.remove("hidden");
  output.textContent += text;
  output.scrollTop = output.scrollHeight;
});

$("selected-filter-button").addEventListener("click", () => {
  showSelectedOnly = !showSelectedOnly;
  renderAlbums();
  updateSelectionSummary();
});
$("clear-selection").addEventListener("click", () => {
  if (copyInProgress) return;
  selectedAlbumIds.clear();
  setCopyStatus("");
  showSelectedOnly = false;
  renderAlbums();
  updateSelectionSummary();
});
$("sort-button").addEventListener("click", () => {
  const nextMode = { random: "alphabetical", alphabetical: "added", added: "random" }[sortMode];
  sortAlbums(nextMode);
});

document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("search-input").focus();
  }
  if (event.key === "Escape") {
    closeModal("connect-modal");
  }
});
