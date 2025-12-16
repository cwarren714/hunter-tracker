const state = {
    map: null,
    markers: [],
    latestId: null,
    admin: false,
    pathLines: [],
};

const GEO_LIMIT = 5;
const geocodeCache = new Map();
let geocodeController = null;

const latestIconUrl = '/seinna.png';
const latestIcon = L.icon({
    iconUrl: latestIconUrl,
    iconSize: [90, 50],
    iconAnchor: [45, 40],
    className: 'sienna-icon',
});

const els = {
    map: document.getElementById('map'),
    history: document.getElementById('history'),
    status: document.getElementById('status'),
    count: document.getElementById('count'),
    loginBtn: document.getElementById('loginBtn'),
    addBtn: document.getElementById('addBtn'),
    loginModal: document.getElementById('loginModal'),
    addModal: document.getElementById('addModal'),
    loginForm: document.getElementById('loginForm'),
    addForm: document.getElementById('addForm'),
    passwordInput: document.getElementById('passwordInput'),
    dateInput: document.getElementById('dateInput'),
    cityInput: document.getElementById('cityInput'),
    latInput: document.getElementById('latInput'),
    lonInput: document.getElementById('lonInput'),
    suggestions: document.getElementById('citySuggestions'),
    loading: document.getElementById('loading'),
};

function init() {
    initMap();
    bindEvents();
    refreshSession();
    loadLocations();
}

function roundCoord(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return NaN;
    return Math.round(num * 100) / 100;
}

function formatCoord(value) {
    const rounded = roundCoord(value);
    return Number.isFinite(rounded) ? rounded.toFixed(2) : 'N/A';
}

function initMap() {
    state.map = L.map(els.map, {
        center: [40.0, -100.0],
        zoom: 3,
        minZoom: 2,
        worldCopyJump: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 8,
        attribution: '&copy; OpenStreetMap contributors',
    }).addTo(state.map);
}

function bindEvents() {
    els.loginBtn.addEventListener('click', () => showModal(els.loginModal));
    els.addBtn.addEventListener('click', () => {
        prefillDate();
        showModal(els.addModal);
        els.cityInput.focus();
    });

    let blurTimer;
    els.cityInput.addEventListener('blur', () => {
        blurTimer = setTimeout(() => hideSuggestions(), 100);
    });
    els.cityInput.addEventListener('focus', () => clearTimeout(blurTimer));
    els.cityInput.addEventListener('keyup', () => maybeGeocode());
    els.cityInput.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
            const first = els.suggestions.querySelector('button');
            if (first) {
                e.preventDefault();
                first.focus();
            }
        }
    });

    document.querySelectorAll('[data-close]').forEach((btn) =>
        btn.addEventListener('click', () => hideAllModals())
    );

    els.loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await handleLogin();
    });

    els.addForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await handleAdd();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hideAllModals();
    });
}

async function refreshSession() {
    try {
        const res = await fetch('/api/session');
        const data = await res.json();
        state.admin = Boolean(data.admin);
        updateAdminUI();
    } catch (err) {
        console.error(err);
    }
}

async function loadLocations() {
    setLoading(true);
    setStatus('Loading locations...');
    try {
        const res = await fetch('/api/locations');
        const data = await res.json();
        state.latestId = data.latestId;
        renderMarkers(data.locations || []);
        renderHistory(data.locations || []);
        setStatus(`Loaded ${data.locations.length} point(s).`);
    } catch (err) {
        console.error(err);
        setStatus('Failed to load locations.');
    } finally {
        setLoading(false);
    }
}

function renderMarkers(locations) {
    state.markers.forEach((m) => state.map.removeLayer(m));
    state.markers = [];
    state.pathLines.forEach((line) => state.map.removeLayer(line));
    state.pathLines = [];

    if (!locations.length) {
        state.map.setView([40, -100], 3);
        return;
    }

    const bounds = [];
    const pathSegments = [];
    let prevPoint = null;

    locations.forEach((loc) => {
        const isLatest = loc.id === state.latestId;
        const latitude = roundCoord(loc.lat);
        const longitude = roundCoord(loc.lon);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
        const currentPoint = [latitude, longitude];
        if (prevPoint) {
            pathSegments.push({
                coords: [prevPoint, currentPoint],
                isLatestSegment: pathSegments.length === 0, // first segment connects latest -> next
            });
        }
        prevPoint = currentPoint;
        const icon = isLatest
            ? latestIcon
            : L.divIcon({
                  className: 'bullseye',
                  iconSize: [18, 18],
                  iconAnchor: [9, 9],
              });
        const marker = L.marker([latitude, longitude], { icon, keyboard: false }).addTo(state.map);
        marker.bindTooltip(`${loc.city} · ${formatDate(loc.recorded_at)} · ${formatCoord(latitude)}, ${formatCoord(longitude)}`, {
            direction: 'top',
            offset: [0, -4],
        });
        state.markers.push(marker);
        bounds.push([latitude, longitude]);
    });

    pathSegments.forEach((segment) => {
        const line = L.polyline(segment.coords, {
            color: segment.isLatestSegment ? 'rgba(34, 211, 238, 0.75)' : 'rgba(248, 113, 113, 0.65)',
            weight: segment.isLatestSegment ? 4 : 3,
            opacity: segment.isLatestSegment ? 0.9 : 0.8,
            dashArray: segment.isLatestSegment ? null : '6 6',
            lineCap: 'round',
            lineJoin: 'round',
        }).addTo(state.map);
        state.pathLines.push(line);
    });

    if (bounds.length) {
        state.map.fitBounds(bounds, { padding: [30, 30] });
    }
}

function renderHistory(locations) {
    els.history.innerHTML = '';
    els.count.textContent = `${locations.length} total`;

    locations.forEach((loc, index) => {
        const li = document.createElement('li');
        const isLatest = loc.id === state.latestId && index === 0;
        const latDisplay = formatCoord(loc.lat);
        const lonDisplay = formatCoord(loc.lon);
        const info = document.createElement('div');
        info.className = 'history-info';
        const city = document.createElement('span');
        city.className = 'city';
        city.textContent = loc.city;
        const meta = document.createElement('span');
        meta.className = 'meta';
        meta.textContent = `${formatDate(loc.recorded_at)} · ${latDisplay}, ${lonDisplay}`;
        info.append(city, meta);

        const actions = document.createElement('div');
        actions.className = 'history-actions';
        if (isLatest) {
            const badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = 'Latest';
            actions.appendChild(badge);
        }
        if (state.admin) {
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'ghost';
            editBtn.textContent = 'Edit';
            editBtn.style.padding = '6px 10px';
            editBtn.addEventListener('click', () => startEdit(loc));

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'ghost';
            delBtn.textContent = 'Delete';
            delBtn.style.padding = '6px 10px';
            delBtn.addEventListener('click', () => deleteLocation(loc.id));

            actions.append(editBtn, delBtn);
        }

        li.append(info, actions);
        els.history.appendChild(li);
    });
}

async function handleLogin() {
    const password = els.passwordInput.value;
    if (!password) return;
    setStatus('Checking password...');
    try {
        const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            setStatus('Incorrect password.');
            return;
        }
        state.admin = true;
        updateAdminUI();
        await loadLocations();
        hideAllModals();
        setStatus('Admin unlocked.');
    } catch (err) {
        console.error(err);
        setStatus('Login failed.');
    }
}

function startEdit(loc) {
    prefillDate(new Date(loc.recorded_at));
    els.cityInput.value = loc.city;
    els.latInput.value = formatCoord(loc.lat);
    els.lonInput.value = formatCoord(loc.lon);
    els.addForm.dataset.editing = String(loc.id);
    showModal(els.addModal);
    els.cityInput.focus();
    setStatus(`Editing ${loc.city}`);
}

async function deleteLocation(id) {
    if (!confirm('Delete this location?')) return;
    setStatus('Deleting...');
    try {
        const res = await fetch(`/api/locations/${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            setStatus(data.error || 'Delete failed.');
            return;
        }
        setStatus('Deleted.');
        await loadLocations();
    } catch (err) {
        console.error(err);
        setStatus('Delete failed.');
    }
}

async function handleAdd() {
    const rawDate = els.dateInput.value;
    const city = els.cityInput.value.trim();
    const lat = roundCoord(els.latInput.value);
    const lon = roundCoord(els.lonInput.value);

    if (!rawDate || !city || !Number.isFinite(lat) || !Number.isFinite(lon)) {
        setStatus('Please complete all fields.');
        return;
    }

    const isoDate = new Date(`${rawDate}Z`).toISOString();

    const editingId = els.addForm.dataset.editing;
    const endpoint = editingId ? `/api/locations/${editingId}` : '/api/locations';
    const method = editingId ? 'PUT' : 'POST';

    setStatus(editingId ? 'Updating...' : 'Saving...');
    try {
        const res = await fetch(endpoint, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ date: isoDate, city, lat, lon }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            setStatus(data.error || 'Save failed.');
            return;
        }
        hideAllModals();
        els.addForm.dataset.editing = '';
        setStatus(editingId ? 'Location updated.' : 'Location saved.');
        await loadLocations();
    } catch (err) {
        console.error(err);
        setStatus('Save failed.');
    }
}

function updateAdminUI() {
    if (state.admin) {
        els.addBtn.classList.remove('hidden');
        els.loginBtn.textContent = 'Admin active';
        els.loginBtn.disabled = true;
    } else {
        els.addBtn.classList.add('hidden');
        els.loginBtn.textContent = 'Admin login';
        els.loginBtn.disabled = false;
    }
}

function showModal(modal) {
    modal.classList.remove('hidden');
}

function hideAllModals() {
    [els.loginModal, els.addModal].forEach((m) => m.classList.add('hidden'));
    els.addForm.dataset.editing = '';
    hideSuggestions();
}

function setStatus(text) {
    els.status.textContent = text;
}

function setLoading(isLoading) {
    if (isLoading) {
        els.loading.classList.remove('hidden');
    } else {
        els.loading.classList.add('hidden');
    }
}

function formatDate(iso) {
    const date = new Date(iso);
    return date.toUTCString().replace('GMT', 'UTC');
}

function prefillDate(date = new Date()) {
    const iso = date.toISOString().slice(0, 16);
    els.dateInput.value = iso;
}

async function lookupGeocode(query) {
    const cached = geocodeCache.get(query);
    if (cached) return cached;

    if (geocodeController) {
        geocodeController.abort();
    }
    geocodeController = new AbortController();
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(query)}&limit=${GEO_LIMIT}`, {
        signal: geocodeController.signal,
    });
    const data = await res.json();
    if (!res.ok || data.error) {
        throw new Error(data.error || 'Lookup failed.');
    }
    if (!data.found || !Array.isArray(data.results)) return [];
    const cleaned = data.results.slice(0, GEO_LIMIT).map((result) => ({
        displayName: result.displayName || result.display_name || 'Unknown location',
        lat: roundCoord(result.lat),
        lon: roundCoord(result.lon),
    }));
    geocodeCache.set(query, cleaned);
    return cleaned;
}

let lookupInFlight = false;
let lookupTimer;
async function maybeGeocode() {
    clearTimeout(lookupTimer);
    const query = els.cityInput.value.trim();
    if (!query) {
        hideSuggestions();
        return;
    }
    lookupTimer = setTimeout(async () => {
        if (lookupInFlight) return;
        lookupInFlight = true;
        setStatus(`Looking up "${query}"...`);
        try {
            const results = await lookupGeocode(query);
            if (!results.length) {
                setStatus('No match found.');
                hideSuggestions();
                return;
            }
            renderSuggestions(results);
            setStatus('Select a result to autofill.');
        } catch (err) {
            console.error(err);
            setStatus(err.name === 'AbortError' ? 'Lookup canceled.' : 'Lookup failed.');
            hideSuggestions();
        } finally {
            lookupInFlight = false;
        }
    }, 200);
}

function renderSuggestions(results) {
    els.suggestions.innerHTML = '';
    results.slice(0, GEO_LIMIT).forEach((result) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = `${result.displayName} (${formatCoord(result.lat)}, ${formatCoord(result.lon)})`;
        btn.addEventListener('click', () => {
            els.cityInput.value = result.displayName;
            els.latInput.value = formatCoord(result.lat);
            els.lonInput.value = formatCoord(result.lon);
            hideSuggestions();
            setStatus('City autofilled from lookup.');
        });
        els.suggestions.appendChild(btn);
    });
    els.suggestions.classList.remove('hidden');
}

function hideSuggestions() {
    els.suggestions.classList.add('hidden');
    els.suggestions.innerHTML = '';
}

init();
