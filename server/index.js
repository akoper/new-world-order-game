// HTTP server: serves the browser client and the JSON API.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createAuth } from './auth.js';
import { createGameService } from './games.js';
import { HttpError } from './errors.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = await openDb();
const auth = createAuth(db);
const games = createGameService(db);
const app = express();

app.set('trust proxy', true); // Cloud Run / load balancer sets X-Forwarded-For
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.use(express.json({ limit: '200kb' }));

// Very small rate limiter for login/registration (per IP, per instance)
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = req.ip + req.path, now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > max) return next(new HttpError(429, 'Too many attempts, try again in a minute'));
    if (hits.size > 10000) hits.clear();
    next();
  };
}

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).then(r => res.json(r)).catch(next);
const need = auth.required();

app.get('/healthz', (req, res) => res.send('ok'));
app.post('/api/register', rateLimit(10, 60_000), wrap(req => auth.register(req.body?.username, req.body?.password)));
app.post('/api/login', rateLimit(10, 60_000), wrap(req => auth.login(req.body?.username, req.body?.password)));
app.post('/api/logout', need, wrap(async req => { await auth.logout(req.token); return { ok: true }; }));
app.get('/api/me', need, wrap(req => ({ user: req.user })));

app.get('/api/games', need, wrap(req => games.list(req.user)));
app.post('/api/games', need, wrap(req => games.create(req.user, req.body)));
app.post('/api/games/:id/join', need, wrap(req => games.join(req.user, req.params.id, req.body)));
app.post('/api/games/:id/leave', need, wrap(req => games.leave(req.user, req.params.id)));
app.post('/api/games/:id/start', need, wrap(req => games.start(req.user, req.params.id)));
app.get('/api/games/:id/status', need, wrap(req => games.status(req.user, req.params.id)));
app.get('/api/games/:id/view', need, wrap(req => games.view(req.user, req.params.id)));
app.post('/api/games/:id/orders', need, wrap(req => games.submitOrders(req.user, req.params.id, req.body)));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/shared', express.static(path.join(root, 'shared'), { maxAge: '5m' }));
app.use(express.static(path.join(root, 'public'), { maxAge: '5m' }));

app.use((err, req, res, next) => {
  const status = err instanceof HttpError ? err.status : (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 && !(err instanceof HttpError) ? 'Server error' : err.message, details: err.details });
});

const port = Number(process.env.PORT) || 8080;
app.listen(port, () => console.log(`New World Order running on http://localhost:${port} (database: ${db.kind})`));
