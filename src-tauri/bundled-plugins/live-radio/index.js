// Live Radio — internet radio for Vibo.
//
// Stations come from Radio Browser (radio-browser.info), a community directory
// with a free API. A station is played as an ordinary http(s) entry marked
// `is_live`: the host (Vibo ≥ 1.0.128) then reconnects it, never seeks it and
// never mistakes it for a song. What it plays arrives as stream titles
// (`api.playback.onStreamTitle`), kept here as the "Heard" list.
//
// ES5 on purpose: the plugin is evaluated with `new Function`, no bundler.

var VIEW = "radio";
var DEFAULT_SERVER = "de1.api.radio-browser.info";
var SERVER_LIST_URL = "https://all.api.radio-browser.info/json/servers";
// Radio Browser asks every client for "AppName/version". scripts/bump.sh keeps
// VERSION in step with manifest.json, and a test checks it.
var VERSION = "0.1.3";
var USER_AGENT = "Vibo-LiveRadio/" + VERSION;
var TIMEOUT_MS = 12000;
var PAGE = 60;
var MAX_RECENT = 12;
var MAX_OFFERED = 100;
var MAX_HEARD = 500;
var HEARD_SHOWN = 200;
// The directory caches its own answers for 10 minutes: asking sooner gets
// the same numbers back.
var REFRESH_MS = 10 * 60 * 1000;
var BYUUID_CHUNK = 100;
// "More like this" starts from two of a station's tags and falls back to one
// when two find fewer stations than this.
var SIMILAR_MIN = 10;

// Radio Browser's most used tags are a mix of genres, countries and regions
// ("south-america", "usa"), so the genre list is chosen by hand.
var GENRES = [
  "ambient", "blues", "chillout", "christmas", "classical", "classic rock", "country", "dance",
  "disco", "drum and bass", "electronic", "folk", "funk", "hip hop", "house", "indie", "jazz",
  "latin", "lounge", "metal", "news", "oldies", "pop", "punk", "reggae", "rock", "soul",
  "sports", "talk", "techno", "trance", "world music", "80s", "90s"
];

var ORDERS = [
  { value: "clickcount", label: "Most played" },
  { value: "clicktrend", label: "Trending" },
  { value: "votes", label: "Most voted" },
  { value: "bitrate", label: "Highest bitrate" },
  { value: "name", label: "Name" }
];

// ---------------------------------------------------------------------------
// Pure helpers (exported at the bottom with a `_` prefix for the tests)
// ---------------------------------------------------------------------------

function trim(s) {
  return s === null || s === undefined ? "" : String(s).replace(/\s+/g, " ").trim();
}

function isHttp(url) {
  return /^https?:\/\/[^\s/]+/i.test(url);
}

/** The few fields kept of a Radio Browser row, or null when it can't be played. */
function toStation(row) {
  if (!row) return null;
  var url = trim(row.url_resolved) || trim(row.url);
  var name = trim(row.name);
  if (!name || !isHttp(url)) return null;
  var favicon = trim(row.favicon);
  var codec = trim(row.codec);
  return {
    id: trim(row.stationuuid) || url,
    uuid: trim(row.stationuuid) || null,
    name: name,
    url: url,
    image: isHttp(favicon) ? favicon : null,
    country: trim(row.country) || null,
    tags: trim(row.tags).split(",").map(trim).filter(Boolean).slice(0, 3),
    codec: codec && codec.toUpperCase() !== "UNKNOWN" ? codec : null,
    bitrate: row.bitrate > 0 ? row.bitrate : null,
    // The fields below describe the station today, so they live in memory
    // only: `kept` drops them before a station is saved, where they would go
    // stale, and `refreshSaved` fetches them again.
    listenersToday: listenersToday(row.clickcount, row.clicktrend),
    // Radio Browser tests every stream from servers in several countries;
    // `lastcheckok` is their majority verdict.
    offline: row.lastcheckok === 0,
    workedAt: Date.parse(trim(row.lastcheckoktime_iso8601)) || null
  };
}

var FRESH_FIELDS = ["listenersToday", "offline", "workedAt"];

/** The station as saved in favorites / recents: without what changes daily. */
function kept(station) {
  var copy = {};
  Object.keys(station).forEach(function (k) { if (FRESH_FIELDS.indexOf(k) < 0) copy[k] = station[k]; });
  return copy;
}

/** People who started a station through Radio Browser in the last 24 hours.
 *  It counts a listener once a day per station. `clickcount` covers every
 *  click the server still keeps — 48 hours on all mirrors
 *  (`clicks_timeout_seconds: 172800`) — and `clicktrend` is the last 24 hours
 *  minus the 24 before, so the last day is (count + trend) / 2. */
function listenersToday(count, trend) {
  if (!(count > 0) || typeof trend !== "number") return null;
  var n = Math.max(0, Math.min(count, Math.round((count + trend) / 2)));
  return n > 0 ? n : null;
}

/** "1 listener today", "940 listeners today", "2.1k …", "12k …". */
function formatListeners(n) {
  if (!(n > 0)) return null;
  var short = n < 1000 ? String(n)
    : n < 10000 ? (Math.floor(n / 100) / 10) + "k"
    : n < 1000000 ? Math.floor(n / 1000) + "k"
    : (Math.floor(n / 100000) / 10) + "M";
  return short + (n === 1 ? " listener today" : " listeners today");
}

/** "Offline since 14:20", "Offline since yesterday", "Offline for 5 days",
 *  or "Offline" when it never worked. */
function formatOffline(workedAt, now) {
  if (!workedAt) return "Offline";
  var d = new Date(workedAt);
  var start = function (t) { return new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime(); };
  var days = Math.round((start(new Date(now)) - start(d)) / 86400000);
  if (days <= 0) return "Offline since " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  if (days === 1) return "Offline since yesterday";
  return "Offline for " + days + " days";
}

/** One row per stream address: the directory holds many copies of a station. */
function dedupe(stations) {
  var seen = {};
  return stations.filter(function (s) {
    var key = "u:" + s.url.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
    if (seen[key]) return false;
    seen[key] = true;
    return true;
  });
}

function toStations(rows) {
  return dedupe((Array.isArray(rows) ? rows : []).map(toStation).filter(Boolean));
}

function describe(station, now) {
  var quality = [station.codec, station.bitrate ? station.bitrate + " kbps" : null].filter(Boolean).join(" ");
  var parts = [
    station.offline ? formatOffline(station.workedAt, now || Date.now()) : null,
    station.country, (station.tags || []).join(", "), quality,
    station.offline ? null : formatListeners(station.listenersToday)
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Your station";
}

/** A copy of `base` with `extra`'s fields on top. */
function withFields(base, extra) {
  var copy = {};
  Object.keys(base).forEach(function (k) { copy[k] = base[k]; });
  Object.keys(extra).forEach(function (k) { copy[k] = extra[k]; });
  return copy;
}

function toTrack(station) {
  return {
    path: station.url,
    title: station.name,
    artist_name: null,
    album_title: null,
    duration_secs: null,
    image_url: station.image,
    kind: "audio",
    is_live: true
  };
}

function searchPath(filters, offset, limit) {
  var q = [
    "limit=" + limit,
    "offset=" + (offset || 0),
    "hidebroken=true",
    "order=" + encodeURIComponent(filters.order || "clickcount"),
    "reverse=" + (filters.order === "name" ? "false" : "true")
  ];
  if (filters.similar) {
    // Every tag in the list has to match.
    q.push("tagList=" + encodeURIComponent(filters.similar.tags.join(",")));
  } else {
    if (filters.query) q.push("name=" + encodeURIComponent(filters.query));
    if (filters.genre) q.push("tag=" + encodeURIComponent(filters.genre));
  }
  if (filters.country) q.push("countrycode=" + encodeURIComponent(filters.country));
  return "/json/stations/search?" + q.join("&");
}

/** A .pls / .m3u is a list of addresses, not audio. (.m3u8 is a stream.) */
function isPlaylistUrl(url) {
  return /\.(pls|m3u)$/i.test(url.split(/[?#]/)[0]);
}

/** The first stream address in a .pls or .m3u file. */
function firstStreamUrl(text) {
  var lines = String(text || "").split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim().replace(/^File\d+\s*=\s*/i, "");
    if (isHttp(line)) return line;
  }
  return null;
}

function hostName(url) {
  var m = /^https?:\/\/([^/:?#]+)/i.exec(url);
  return m ? m[1].replace(/^www\./i, "") : url;
}

/** The heard list with one more song. The song a station is still on (a
 *  reconnect, a restart) is not a second one. */
function addHeard(list, entry) {
  var last = list[0];
  if (last && last.title === entry.title && last.artist === entry.artist && last.station === entry.station) return list;
  // The time is also the row's id: two songs never share one.
  var at = last && last.at >= entry.at ? last.at + 1 : entry.at;
  return [withFields(entry, { at: at })].concat(list).slice(0, MAX_HEARD);
}

/** When a song was heard: Vibo Mobile hands over the songs of a screen-off
 *  hour together, each with its own time in `at`. */
function heardAt(change, now) {
  return typeof change.at === "number" && change.at > 0 && change.at <= now ? change.at : now;
}

function pad(n) {
  return n < 10 ? "0" + n : String(n);
}

function formatWhen(at, now) {
  var d = new Date(at);
  var time = pad(d.getHours()) + ":" + pad(d.getMinutes());
  var start = function (t) { return new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime(); };
  var days = Math.round((start(new Date(now)) - start(d)) / 86400000);
  if (days === 0) return time;
  if (days === 1) return "Yesterday " + time;
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + time;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

var api = null;
var unsubs = [];
var server = DEFAULT_SERVER;
var favorites = [];
var recents = [];
// What the last searches from outside the view answered (Home, Cmd/Ctrl+K), so
// the host can ask to play one of them.
var offered = [];
var heard = [];
var countries = [];
var tab = "stations";
// `similar` ({ id, name, tags }) replaces name and genre with "stations like
// this one" until the user searches or picks a genre.
var filters = { query: "", country: "", genre: "", order: "clickcount", similar: null };
var refreshedAt = 0;
// `seq` outdates answers to a search the user has already changed.
var results = { stations: [], offset: 0, more: false, loading: false, error: null, started: false, seq: 0 };
var form = { name: "", url: "", busy: false };
var confirmClear = false;

function save(key, value) {
  api.storage.set(key, value).catch(function (e) { console.error("Failed to save " + key + ":", e); });
}

// ---------------------------------------------------------------------------
// Radio Browser
// ---------------------------------------------------------------------------

async function request(url) {
  var res = await api.network.fetch(url, { headers: { "User-Agent": USER_AGENT }, timeoutMs: TIMEOUT_MS });
  if (res.status < 200 || res.status >= 300) throw new Error("The station directory answered " + res.status);
  return res.json();
}

/** Ask the directory, moving to another of its servers when one is down. */
async function directory(path) {
  try {
    return await request("https://" + server + path);
  } catch (first) {
    console.error("Radio Browser server " + server + " failed:", first);
    var names = [];
    try {
      (await request(SERVER_LIST_URL)).forEach(function (s) {
        var name = trim(s && s.name).toLowerCase();
        if (/^[a-z0-9-]+\.api\.radio-browser\.info$/.test(name) && name !== server && names.indexOf(name) < 0) names.push(name);
      });
    } catch (e) {
      console.error("Couldn't list the Radio Browser servers:", e);
    }
    for (var i = 0; i < names.length; i++) {
      try {
        var answer = await request("https://" + names[i] + path);
        server = names[i];
        return answer;
      } catch (e2) {
        console.error("Radio Browser server " + names[i] + " failed:", e2);
      }
    }
    throw first;
  }
}

async function search(append) {
  var seq = ++results.seq;
  var offset = append ? results.offset : 0;
  results.loading = true;
  results.started = true;
  results.error = null;
  if (!append) results.stations = [];
  render();
  try {
    var rows = await directory(searchPath(filters, offset, PAGE));
    if (seq !== results.seq) return;
    var like = filters.similar;
    if (like && !append && like.tags.length > 1 && (Array.isArray(rows) ? rows.length : 0) < SIMILAR_MIN) {
      like.tags = like.tags.slice(0, 1);
      return search(false);
    }
    var found = toStations(rows);
    if (like) found = found.filter(function (s) { return s.id !== like.id; });
    results.stations = append ? dedupe(results.stations.concat(found)) : found;
    results.offset = offset + PAGE;
    results.more = Array.isArray(rows) && rows.length === PAGE;
  } catch (e) {
    if (seq !== results.seq) return;
    console.error("Station search failed:", e);
    results.error = "Couldn't reach the station directory. Check your connection and try again.";
  }
  results.loading = false;
  render();
}

async function loadCountries() {
  if (countries.length) return;
  try {
    var rows = await directory("/json/countries?order=name&hidebroken=true");
    countries = (Array.isArray(rows) ? rows : [])
      .filter(function (c) { return c && c.iso_3166_1 && trim(c.name); })
      .map(function (c) { return { value: c.iso_3166_1, label: trim(c.name).replace(/^The /, "") }; })
      .sort(function (a, b) { return a.label < b.label ? -1 : a.label > b.label ? 1 : 0; });
    render();
  } catch (e) {
    console.error("Couldn't load the country list:", e);
  }
}

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

function sameStation(a) {
  return function (b) { return a.id === b.id || a.url === b.url; };
}

function isFavorite(station) {
  return favorites.some(sameStation(station));
}

function findStation(id) {
  return favorites.concat(recents, results.stations).filter(function (s) { return s.id === id; })[0] || null;
}

/** The station the host's own list asks to play: `url`, and `name` / `image` in
 *  case it isn't known here any more (the plugin restarted since). */
function stationByUrl(data) {
  var url = trim(data && data.url);
  if (!isHttp(url)) return null;
  return favorites.concat(recents, results.stations, offered).filter(function (s) { return s.url === url; })[0] || {
    id: url, uuid: null, name: trim(data.name) || url, url: url, image: isHttp(trim(data.image)) ? trim(data.image) : null,
    country: null, tags: [], codec: null, bitrate: null
  };
}

function play(station) {
  api.playback.playTracks([toTrack(station)], 0, { name: station.name, coverUrl: station.image, source: "live-radio" });
  recents = [station].concat(recents.filter(function (s) { return !sameStation(station)(s); })).slice(0, MAX_RECENT);
  save("recents", recents.map(kept));
  render();
  // Radio Browser asks players to report a play: it is what its ranking is.
  if (station.uuid) {
    directory("/json/url/" + encodeURIComponent(station.uuid)).catch(function (e) {
      console.error("Couldn't count the play:", e);
    });
  }
}

function setFavorite(station, on) {
  favorites = favorites.filter(function (s) { return !sameStation(station)(s); });
  if (on) favorites = favorites.concat([station]);
  save("favorites", favorites.map(kept));
  render();
}

/** Your favorites and recent stations as the directory has them now: logo,
 *  address, quality, today's listeners and whether the stream works. One
 *  request per 100 stations, at most once per REFRESH_MS. Stations the
 *  directory no longer lists are left as they are. */
async function refreshSaved() {
  var now = Date.now();
  if (now - refreshedAt < REFRESH_MS) return;
  var uuids = [];
  favorites.concat(recents).forEach(function (s) { if (s.uuid && uuids.indexOf(s.uuid) < 0) uuids.push(s.uuid); });
  if (!uuids.length) return;
  refreshedAt = now;
  var fresh = {};
  try {
    for (var i = 0; i < uuids.length; i += BYUUID_CHUNK) {
      var chunk = uuids.slice(i, i + BYUUID_CHUNK).map(encodeURIComponent).join(",");
      toStations(await directory("/json/stations/byuuid?uuids=" + chunk)).forEach(function (s) {
        if (s.uuid) fresh[s.uuid] = s;
      });
    }
  } catch (e) {
    console.error("Couldn't refresh your stations:", e);
    refreshedAt = 0;
    return;
  }
  if (!api) return;
  var update = function (list) {
    return list.map(function (s) {
      var f = s.uuid && fresh[s.uuid];
      if (!f) return s;
      // A name the user typed when adding the station stays theirs.
      return s.ownName ? withFields(f, { name: s.name, ownName: true }) : f;
    });
  };
  favorites = update(favorites);
  recents = update(recents);
  save("favorites", favorites.map(kept));
  save("recents", recents.map(kept));
  render();
}

/** The directory's entry for a stream address, or null. */
async function listedAt(urls) {
  for (var i = 0; i < urls.length; i++) {
    if (urls.indexOf(urls[i]) < i) continue;
    try {
      var found = toStations(await directory("/json/stations/byurl?url=" + encodeURIComponent(urls[i])));
      if (found.length) return found[0];
    } catch (e) {
      console.error("Couldn't look the station up in the directory:", e);
      return null;
    }
  }
  return null;
}

function showSimilar(station) {
  if (!station.tags || !station.tags.length) return;
  filters.similar = { id: station.id, name: station.name, tags: station.tags.slice(0, 2) };
  filters.query = "";
  filters.genre = "";
  tab = "discover";
  confirmClear = false;
  search(false);
  loadCountries();
}

async function addOwn() {
  var url = trim(form.url);
  if (form.busy) return;
  if (!isHttp(url)) {
    api.ui.showNotification("Enter the station's stream address, starting with http:// or https://");
    return;
  }
  form.busy = true;
  render();
  try {
    var stream = url;
    if (isPlaylistUrl(url)) {
      var res = await api.network.fetch(url, { headers: { "User-Agent": USER_AGENT }, timeoutMs: TIMEOUT_MS });
      stream = res.status >= 200 && res.status < 300 ? firstStreamUrl(await res.text()) : null;
      if (!stream) throw new Error("no stream address in the playlist file");
    }
    var name = trim(form.name);
    var station = {
      id: stream, uuid: null, name: name || hostName(stream), url: stream,
      image: null, country: null, tags: [], codec: null, bitrate: null
    };
    // A station the directory lists gets its name, logo, country and tags —
    // and is refreshed and counted like one found in Discover. It still plays
    // the address the user gave.
    var listed = await listedAt([stream, url]);
    if (listed) {
      station = withFields(listed, { url: stream });
      if (name) station = withFields(station, { name: name, ownName: true });
    }
    form = { name: "", url: "", busy: false };
    setFavorite(station, true);
  } catch (e) {
    console.error("Couldn't add the station:", e);
    form.busy = false;
    api.ui.showNotification("Couldn't read a stream address from that playlist file. Try the station's direct stream address.");
    render();
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

function stationRow(station) {
  return {
    id: station.id,
    title: station.name,
    subtitle: describe(station),
    imageUrl: station.image || undefined,
    path: station.url,
    kind: "audio",
    isLive: true,
    action: "play-station",
    actions: ["play-station", isFavorite(station) ? "unfavorite" : "favorite"]
      .concat(station.tags && station.tags.length ? ["similar"] : [])
  };
}

function stationList(stations) {
  return {
    type: "track-row-list",
    items: stations.map(stationRow),
    selectable: true,
    selectionMode: "single",
    artwork: "cached",
    actions: [
      { id: "play-station", label: "Play", icon: "▶" },
      { id: "favorite", label: "Add to favorites", icon: "☆" },
      { id: "unfavorite", label: "Remove from favorites", icon: "★" },
      { id: "similar", label: "More like this", icon: "≈" }
    ]
  };
}

function column(children) {
  return { type: "layout", direction: "vertical", children: children };
}

function stationsTab() {
  var out = [];
  if (favorites.length) {
    out.push({ type: "section", title: "Favorites", children: [stationList(favorites)] });
  } else {
    out.push({ type: "text", content: "<p>No favorites yet. Find stations in <b>Discover</b> and star the ones you like.</p>" });
    out.push({ type: "button", label: "Discover stations", action: "open-discover", variant: "accent" });
  }
  var others = recents.filter(function (s) { return !isFavorite(s); });
  if (others.length) out.push({ type: "section", title: "Recently played", children: [stationList(others)] });
  out.push({
    type: "section",
    title: "Add a station by its address",
    children: [
      { type: "text-input", placeholder: "Stream address (https://…)", action: "form-url", value: form.url },
      { type: "text-input", placeholder: "Name (optional)", action: "form-name", value: form.name },
      { type: "button", label: form.busy ? "Adding…" : "Add to favorites", action: "add-own", variant: "secondary", disabled: form.busy }
    ]
  });
  return out;
}

function discoverTab() {
  var option = function (g) { return { value: g, label: g.charAt(0).toUpperCase() + g.slice(1) }; };
  var out = [
    { type: "search-input", placeholder: "Search stations by name", action: "search", value: filters.query, submitOnly: true, buttonLabel: "Search" },
    {
      type: "layout",
      direction: "horizontal",
      children: [
        { type: "select", label: "Genre", action: "set-genre", value: filters.genre, options: [{ value: "", label: "Any genre" }].concat(GENRES.map(option)) },
        { type: "select", label: "Country", action: "set-country", value: filters.country, options: [{ value: "", label: "Any country" }].concat(countries) },
        { type: "select", label: "Sort by", action: "set-order", value: filters.order, options: ORDERS }
      ]
    }
  ];
  if (filters.similar) {
    out.push({
      type: "toolbar",
      buttons: [{ label: "Show all stations", action: "clear-similar" }],
      status: "Stations like \u201c" + filters.similar.name + "\u201d: " + filters.similar.tags.join(", ")
    });
  }
  if (results.stations.length) out.push(stationList(results.stations));
  if (results.error) {
    out.push({ type: "toolbar", buttons: [{ label: "Try again", action: "retry" }], status: results.error, statusVariant: "error" });
  } else if (results.loading) {
    out.push({ type: "loading", message: "Loading stations…" });
  } else if (!results.stations.length) {
    out.push({ type: "text", content: filters.similar
      ? "<p>No other stations share these tags" + (filters.country ? " in this country" : "") + ".</p>"
      : "<p>No stations match. Try another name, genre or country.</p>" });
  } else if (results.more) {
    out.push({ type: "button", label: "Show more", action: "more", variant: "secondary" });
  }
  return out;
}

function heardTab() {
  if (!heard.length) {
    return [{ type: "text", content: "<p>Songs your stations play are listed here, when the station says what it is playing.</p>" }];
  }
  var now = Date.now();
  var out = [confirmClear
    ? { type: "confirm", message: "Clear the list of songs you heard?", confirmLabel: "Clear", confirmVariant: "danger", confirmAction: "clear-heard", cancelAction: "cancel-clear" }
    : { type: "toolbar", buttons: [{ label: "Clear list", action: "ask-clear" }], status: heard.length + (heard.length === 1 ? " song" : " songs") }];
  // A song, not the station's recording of it: playing one finds it in the
  // library or through the streaming plugins, like any track known by name.
  out.push({
    type: "track-row-list",
    items: heard.slice(0, HEARD_SHOWN).map(function (h) {
      return {
        id: "heard:" + h.at,
        title: h.title,
        subtitle: h.artist + " · " + h.station + " · " + formatWhen(h.at, now),
        artistName: h.artist,
        kind: "audio",
        action: "play-heard"
      };
    }),
    selectable: true,
    artwork: "cached",
    actions: [{ id: "play-heard", label: "Play this song", icon: "▶" }]
  });
  return out;
}

function render() {
  if (!api) return;
  var body = tab === "discover" ? discoverTab() : tab === "heard" ? heardTab() : stationsTab();
  api.ui.setViewData(VIEW, column([
    {
      type: "tabs",
      tabs: [
        { id: "stations", label: "My stations", count: favorites.length },
        { id: "discover", label: "Discover" },
        { id: "heard", label: "Songs heard", count: heard.length }
      ],
      activeTab: tab,
      action: "set-tab"
    }
  ].concat(body)), { scrollKey: tab });
}

function openTab(next) {
  tab = next;
  confirmClear = false;
  render();
  if (tab === "discover") {
    if (!results.started) search(false);
    loadCountries();
  } else if (tab === "stations") {
    refreshSaved();
  }
}

// ---------------------------------------------------------------------------
// Host hooks
// ---------------------------------------------------------------------------

function onStreamTitle(change) {
  if (!change || !change.song || !change.station) return;
  var next = addHeard(heard, {
    title: change.song.title,
    artist: change.song.artistName,
    station: change.station.title,
    at: heardAt(change, Date.now())
  });
  if (next === heard) return;
  heard = next;
  save("heard", heard);
  render();
}

function rowIds(data) {
  if (!data) return [];
  return data.selectedIds && data.selectedIds.length ? data.selectedIds : data.itemId ? [data.itemId] : [];
}

function withStation(fn) {
  return function (data) {
    var station = findStation(rowIds(data)[0]);
    if (station) fn(station);
  };
}

function registerActions() {
  var on = function (id, fn) { api.ui.onAction(id, fn); };
  on("set-tab", function (d) { openTab(d && (d.tabId || d.tab || d.id)); });
  on("open-discover", function () { openTab("discover"); });
  on("search", function (d) { filters.query = trim(d && d.query); filters.similar = null; search(false); });
  on("set-genre", function (d) { filters.genre = trim(d && d.value); filters.similar = null; search(false); });
  on("clear-similar", function () { filters.similar = null; search(false); });
  on("similar", withStation(showSimilar));
  on("set-country", function (d) { filters.country = trim(d && d.value); save("country", filters.country); search(false); });
  on("set-order", function (d) { filters.order = trim(d && d.value) || "clickcount"; search(false); });
  on("retry", function () { search(results.stations.length > 0); loadCountries(); });
  on("more", function () { if (!results.loading) search(true); });
  on("play-station", function (d) {
    var station = findStation(rowIds(d)[0]) || stationByUrl(d);
    if (station) play(station);
  });
  on("favorite", withStation(function (s) { setFavorite(s, true); }));
  on("unfavorite", withStation(function (s) { setFavorite(s, false); }));
  // Typing must not re-render: the host's input owns the text meanwhile.
  on("form-url", function (d) { form.url = (d && d.value) || ""; });
  on("form-name", function (d) { form.name = (d && d.value) || ""; });
  on("form-url:submit", function (d) { form.url = (d && d.value) || ""; addOwn(); });
  on("form-name:submit", function (d) { form.name = (d && d.value) || ""; addOwn(); });
  on("add-own", addOwn);
  on("ask-clear", function () { confirmClear = true; render(); });
  on("cancel-clear", function () { confirmClear = false; render(); });
  on("clear-heard", function () { heard = []; confirmClear = false; save("heard", heard); render(); });
  on("play-heard", function (d) {
    var ids = rowIds(d);
    var songs = heard.filter(function (h) { return ids.indexOf("heard:" + h.at) >= 0; }).map(function (h) {
      return { title: h.title, artist_name: h.artist, kind: "audio" };
    });
    if (songs.length) api.playback.playTracks(songs, 0);
  });
}

async function load(key, fallback) {
  try {
    var value = await api.storage.get(key);
    return Array.isArray(fallback) ? (Array.isArray(value) ? value : fallback) : (value || fallback);
  } catch (e) {
    console.error("Failed to read " + key + ":", e);
    return fallback;
  }
}

async function activate(hostApi) {
  api = hostApi;
  registerActions();
  favorites = await load("favorites", []);
  recents = await load("recents", []);
  heard = await load("heard", []);
  filters.country = await load("country", "");

  if (typeof api.playback.onStreamTitle === "function") unsubs.push(api.playback.onStreamTitle(onStreamTitle));

  unsubs.push(api.home.onFetchShelf("favorites", async function (limit) {
    if (!favorites.length) return { status: "empty" };
    return {
      status: "ok",
      items: favorites.slice(0, limit || 20).map(function (s) {
        return { id: s.id, name: s.name, coverUrl: s.image || undefined, subtitle: describe(s), tracks: [toTrack(s)] };
      })
    };
  }));

  unsubs.push(api.search.onQuery("stations", async function (query, limit) {
    try {
      var found = toStations(await directory(searchPath({ query: trim(query), order: "clickcount" }, 0, Math.max(limit || 10, 10))));
      if (!found.length) return { status: "empty" };
      offered = dedupe(found.concat(offered)).slice(0, MAX_OFFERED);
      return {
        status: "ok",
        tracks: found.slice(0, limit || 10).map(function (s) {
          var t = toTrack(s);
          t.snippet = describe(s);
          return t;
        })
      };
    } catch (e) {
      console.error("Station search failed:", e);
      return { status: "error", message: "Couldn't reach the station directory" };
    }
  }));

  render();
  refreshSaved();
}

function deactivate() {
  unsubs.forEach(function (off) { if (typeof off === "function") off(); });
  unsubs = [];
  results.seq++;
  api = null;
}

return {
  activate: activate,
  deactivate: deactivate,
  _toStation: toStation,
  _toStations: toStations,
  _describe: describe,
  _formatListeners: formatListeners,
  _listenersToday: listenersToday,
  _formatOffline: formatOffline,
  _version: VERSION,
  _searchPath: searchPath,
  _isPlaylistUrl: isPlaylistUrl,
  _firstStreamUrl: firstStreamUrl,
  _addHeard: addHeard,
  _formatWhen: formatWhen
};
