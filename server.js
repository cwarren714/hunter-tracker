const fs = require('fs');
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const DEFAULT_GEOCODE_LIMIT = 5;
const COOKIE_NAME = 'admin';
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const USER_AGENT = 'hunter-tracker/1.0';

if (!ADMIN_PASSWORD) {
    console.warn('ADMIN_PASSWORD is not set; login will always fail.');
}

const dataDir = path.join(__dirname, 'data');
const dbPath = path.join(dataDir, 'locations.db');
fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(dbPath);
db.exec(`
  CREATE TABLE IF NOT EXISTS locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recorded_at TEXT NOT NULL,
    city TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL
  );
`);

const insertLocation = db.prepare(
    'INSERT INTO locations (recorded_at, city, lat, lon) VALUES (?, ?, ?, ?)'
);
const listLocations = db.prepare(
    'SELECT id, recorded_at, city, lat, lon FROM locations ORDER BY datetime(recorded_at) DESC, id DESC'
);
const latestLocation = db.prepare(
    'SELECT id FROM locations ORDER BY datetime(recorded_at) DESC, id DESC LIMIT 1'
);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function roundCoord(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return NaN;
    return Math.round(num * 100) / 100;
}

function isAdmin(req) {
    const raw = req.headers.cookie;
    if (!raw) return false;
    return raw
        .split(';')
        .map((chunk) => chunk.trim())
        .some((chunk) => chunk === `${COOKIE_NAME}=true`);
}

function requireAdmin(req, res, next) {
    if (!isAdmin(req)) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    return next();
}

app.get('/api/locations', (_req, res) => {
    const rows = listLocations.all();
    const latest = latestLocation.get();
    res.json({
        latestId: latest ? latest.id : null,
        locations: rows,
    });
});

app.post('/api/login', (req, res) => {
    const { password } = req.body || {};
    if (!password || password !== ADMIN_PASSWORD) {
        return res.status(401).json({ ok: false, error: 'Invalid password' });
    }
    res.cookie(COOKIE_NAME, 'true', {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: COOKIE_MAX_AGE,
    });
    return res.json({ ok: true });
});

app.get('/api/session', (req, res) => {
    res.json({ admin: isAdmin(req) });
});

app.post('/api/locations', requireAdmin, (req, res) => {
    const { date, city, lat, lon } = req.body || {};
    if (!date || !city || lat === undefined || lon === undefined) {
        return res.status(400).json({ error: 'Missing fields' });
    }

    const latitude = roundCoord(lat);
    const longitude = roundCoord(lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return res.status(400).json({ error: 'Invalid coordinates' });
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        return res.status(400).json({ error: 'Coordinates out of range' });
    }

    const trimmedCity = String(city).trim();
    insertLocation.run(String(date), trimmedCity, latitude, longitude);
    const latest = latestLocation.get();
    return res.status(201).json({ ok: true, latestId: latest ? latest.id : null });
});

app.put('/api/locations/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
        return res.status(400).json({ error: 'Invalid id' });
    }
    const { date, city, lat, lon } = req.body || {};
    if (!date || !city || lat === undefined || lon === undefined) {
        return res.status(400).json({ error: 'Missing fields' });
    }
    const latitude = roundCoord(lat);
    const longitude = roundCoord(lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return res.status(400).json({ error: 'Invalid coordinates' });
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        return res.status(400).json({ error: 'Coordinates out of range' });
    }
    const trimmedCity = String(city).trim();
    const stmt = db.prepare(
        'UPDATE locations SET recorded_at = ?, city = ?, lat = ?, lon = ? WHERE id = ?'
    );
    const result = stmt.run(String(date), trimmedCity, latitude, longitude, id);
    if (result.changes === 0) {
        return res.status(404).json({ error: 'Not found' });
    }
    const latest = latestLocation.get();
    return res.json({ ok: true, latestId: latest ? latest.id : null });
});

app.delete('/api/locations/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
        return res.status(400).json({ error: 'Invalid id' });
    }
    const stmt = db.prepare('DELETE FROM locations WHERE id = ?');
    const result = stmt.run(id);
    if (result.changes === 0) {
        return res.status(404).json({ error: 'Not found' });
    }
    const latest = latestLocation.get();
    return res.json({ ok: true, latestId: latest ? latest.id : null });
});

// Lightweight geocode lookup using Open-Meteo (no key, generous free tier). Server-side to avoid CORS/key exposure.
app.get('/api/geocode', async (req, res) => {
    const query = (req.query.q || '').toString().trim();
    if (!query) {
        return res.status(400).json({ error: 'Missing query' });
    }
    const limitParam = Number(req.query.limit);
    const limit = Number.isInteger(limitParam)
        ? Math.min(Math.max(limitParam, 1), 10)
        : DEFAULT_GEOCODE_LIMIT;
    try {
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
            query
        )}&count=${limit}&format=json&language=en`;
        const response = await fetch(url, {
            headers: {
                'User-Agent': USER_AGENT,
            },
        });
        if (!response.ok) {
            return res.status(502).json({ error: 'Lookup failed' });
        }
        const payload = (await response.json()) || {};
        if (!Array.isArray(payload.results) || payload.results.length === 0) {
            return res.json({ found: false, results: [] });
        }
        const formatted = payload.results.slice(0, limit).map((hit) => {
            const parts = [hit.name, hit.admin1, hit.country].filter(Boolean);
            return {
                displayName: parts.join(', ') || hit.name || 'Unknown',
                lat: Number(hit.latitude),
                lon: Number(hit.longitude),
            };
        });
        return res.json({
            found: true,
            results: formatted,
        });
    } catch (err) {
        console.error('Geocode error', err);
        return res.status(500).json({ error: 'Lookup error' });
    }
});

app.get(/^\/(?!api).*/, (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
