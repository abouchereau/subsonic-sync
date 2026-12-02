const $ = id => document.getElementById(id);
let albums = [];
let visibleAlbums = [];
let coverCache = new Map();
let selectedArtist = null;
let sortMode = "random";
let searchTimer = null;
let searchAlbumIds = null;
let connected = false;

function setStatus(message, right = "") {
  $("status-message").textContent = message;
  $("status-right").textContent = right;
}
function showModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }

async function finishConnection(info) {
  connected = true;
  $("status-dot").classList.add("online");
  $("connection-label").textContent = "Connecté";
  $("server-label").textContent = `${info.server} · ${info.version}`;
  $("connection-action").textContent = "Changer de serveur";
  closeModal("connect-modal");
  $("welcome-panel").classList.add("hidden");
  $("library-panel").classList.remove("hidden");
  setStatus("Connexion réussie", "Chargement de la bibliothèque…");
  await loadAlbums();
}

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", () => closeModal(button.dataset.close));
});
["connect-modal", "album-modal"].forEach(id => {
  $(id).addEventListener("click", e => { if (e.target.id === id) closeModal(id); });
});
$("connection-action").addEventListener("click", () => showModal("connect-modal"));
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
  try {
    albums = await window.musicSync.getAlbums();
    shuffleAlbums(albums);
    sortMode = "random";
    $("sort-button").innerHTML = 'Aléatoire <span>⌄</span>';
    $("album-count").textContent = albums.length.toLocaleString("fr-FR");
    $("results-label").textContent = `${albums.length.toLocaleString("fr-FR")} albums`;
    $("filter-label").textContent = "Toute la bibliothèque";
    selectedArtist = null;
    searchAlbumIds = null;
    renderArtistStrip();
    renderAlbums();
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
function artistsList() {
  return [...new Set(albums.map(a => a.artist).filter(Boolean))]
    .sort((a,b) => a.localeCompare(b, "fr", {sensitivity:"base"}));
}
function renderArtistStrip() {
  const strip = $("artist-strip");
  strip.innerHTML = "";
  const artists = artistsList();
  const visible = artists.slice(0, 60);
  if (artists.length) {
    const all = document.createElement("button");
    all.className = `artist-chip ${selectedArtist === null ? "selected" : ""}`;
    all.textContent = "Tous";
    all.addEventListener("click", () => { selectedArtist = null; renderArtistStrip(); renderAlbums(); });
    strip.appendChild(all);
    visible.forEach(artist => {
      const chip = document.createElement("button");
      chip.className = `artist-chip ${selectedArtist === artist ? "selected" : ""}`;
      chip.textContent = artist;
      chip.addEventListener("click", () => { selectedArtist = artist; renderArtistStrip(); renderAlbums(); });
      strip.appendChild(chip);
    });
    if (artists.length > visible.length) {
      const note = document.createElement("span");
      note.className = "artist-chip";
      note.textContent = `+ ${artists.length-visible.length} autres (utilisez la recherche)`;
      strip.appendChild(note);
    }
  }
}

function currentFilteredAlbums() {
  let result = albums;
  if (selectedArtist) result = result.filter(a => a.artist === selectedArtist);
  if (searchAlbumIds) {
    result = result.filter(a =>
      searchAlbumIds.has(String(a.id)) ||
      searchAlbumIds.has(String(a.id)) ||
      (a.artist || "").toLocaleLowerCase("fr").includes($("search-input").value.toLocaleLowerCase("fr")) ||
      (a.name || a.title || "").toLocaleLowerCase("fr").includes($("search-input").value.toLocaleLowerCase("fr"))
    );
  } else {
    const q = $("search-input").value.trim().toLocaleLowerCase("fr");
    if (q) result = result.filter(a =>
      (a.artist || "").toLocaleLowerCase("fr").includes(q) ||
      (a.name || a.title || "").toLocaleLowerCase("fr").includes(q)
    );
  }
  return result;
}

async function loadCover(album) {
  const key = String(album.id);
  if (coverCache.has(key)) return coverCache.get(key);
  const coverId = album.coverArt || album.id;
  try {
    const data = await window.musicSync.getCover(coverId, 320);
    coverCache.set(key, data || "");
    return data || "";
  } catch {
    coverCache.set(key, "");
    return "";
  }
}

function renderAlbums() {
  const grid = $("album-grid");
  const result = currentFilteredAlbums();
  visibleAlbums = result;
  $("results-label").textContent = `${result.length.toLocaleString("fr-FR")} album${result.length > 1 ? "s" : ""}`;
  grid.innerHTML = "";
  $("empty-state").classList.toggle("hidden", result.length !== 0);
  if (!result.length) return;

  const fragment = document.createDocumentFragment();
  result.forEach(album => {
    const card = document.createElement("article");
    card.className = "album-card";
    const cover = document.createElement("div");
    cover.className = "cover-wrap";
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
    card.addEventListener("click", () => openAlbum(album));
    fragment.appendChild(card);
    loadCover(album).then(src => {
      if (!src || !cover.isConnected) return;
      const img = document.createElement("img");
      img.alt = `Pochette de ${album.name || album.title || ""}`;
      img.src = src;
      cover.replaceChildren(img);
    });
  });
  grid.appendChild(fragment);
}

$("search-input").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const query = $("search-input").value.trim();
  if (!query) {
    searchAlbumIds = null;
    renderAlbums();
    setStatus("Recherche effacée", "Bibliothèque Subsonic");
    return;
  }
  // Affichage immédiat sur artiste et album, puis recherche serveur pour les titres.
  searchAlbumIds = null;
  renderAlbums();
  searchTimer = setTimeout(async () => {
    if (!connected || query !== $("search-input").value.trim()) return;
    try {
      const found = await window.musicSync.search(query);
      if (query !== $("search-input").value.trim()) return;
      searchAlbumIds = new Set([...found.albumIds, ...found.songAlbumIds]);
      renderAlbums();
      setStatus(`Recherche : ${query}`, `${visibleAlbums.length} résultat(s)`);
    } catch (err) {
      setStatus("Recherche locale", err.message);
    }
  }, 350);
});

$("nav-all").addEventListener("click", () => {
  selectedArtist = null;
  $("page-title").textContent = "Tous les albums";
  $("artist-strip").classList.add("hidden");
  renderAlbums();
});
$("nav-artists").addEventListener("click", () => {
  selectedArtist = null;
  $("page-title").textContent = "Artistes";
  $("artist-strip").classList.remove("hidden");
  renderArtistStrip();
  renderAlbums();
});
$("sort-button").addEventListener("click", () => {
  const nextMode = { random: "alphabetical", alphabetical: "added", added: "random" }[sortMode];
  sortAlbums(nextMode);
});

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return "";
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `${min}:${String(sec).padStart(2,"0")}`;
}
async function openAlbum(album) {
  showModal("album-modal");
  $("album-detail").innerHTML = '<div class="loading">Chargement des informations de l’album…</div>';
  try {
    const detail = await window.musicSync.getAlbum(album.id);
    const cover = await loadCover(album);
    const songs = Array.isArray(detail.song) ? detail.song : (detail.song ? [detail.song] : []);
    const wrapper = document.createElement("div");
    wrapper.className = "detail-layout";
    const image = document.createElement("img");
    image.className = "detail-cover";
    image.alt = "Pochette";
    if (cover) image.src = cover;
    else image.src = "";
    const content = document.createElement("div");
    const eyebrow = document.createElement("div");
    eyebrow.className = "eyebrow";
    eyebrow.textContent = "DÉTAIL DE L'ALBUM";
    const title = document.createElement("h2");
    title.className = "detail-title";
    title.textContent = detail.name || detail.title || "Album sans titre";
    const artist = document.createElement("div");
    artist.className = "detail-artist";
    artist.textContent = detail.artist || album.artist || "Artiste inconnu";
    const meta = document.createElement("div");
    meta.className = "detail-meta";
    meta.textContent = [detail.year, detail.genre, `${songs.length} titres`].filter(Boolean).join(" · ");
    const list = document.createElement("div");
    list.className = "track-list";
    songs.forEach((song, index) => {
      const row = document.createElement("div");
      row.className = "track";
      const num = document.createElement("span"); num.className = "track-number"; num.textContent = String(song.track || index+1).padStart(2,"0");
      const name = document.createElement("span"); name.className = "track-name"; name.textContent = song.title || "Titre inconnu";
      const duration = document.createElement("span"); duration.className = "track-duration"; duration.textContent = formatDuration(song.duration);
      row.append(num,name,duration); list.appendChild(row);
    });
    content.append(eyebrow,title,artist,meta,list);
    wrapper.append(image,content);
    $("album-detail").replaceChildren(wrapper);
  } catch (err) {
    $("album-detail").textContent = `Impossible de charger l'album : ${err.message}`;
  }
}

document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("search-input").focus();
  }
  if (event.key === "Escape") {
    closeModal("connect-modal");
    closeModal("album-modal");
  }
});
