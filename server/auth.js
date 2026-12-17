// Accounts and sessions. Passwords are hashed with scrypt; session tokens are random and
// only their SHA-256 hash is stored, so a database leak does not leak usable tokens.
import { scrypt, randomBytes, timingSafeEqual, createHash, randomUUID } from 'node:crypto';
import { HttpError } from './errors.js';

const SESSION_DAYS = 30;
const scryptAsync = (pw, salt) => new Promise((res, rej) =>
  scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => e ? rej(e) : res(k)));
export const sha256 = s => createHash('sha256').update(s).digest('hex');

async function hashPassword(pw) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${(await scryptAsync(pw, salt)).toString('hex')}`;
}
async function verifyPassword(pw, stored) {
  const [, s, h] = stored.split('$');
  const k = await scryptAsync(pw, Buffer.from(s, 'hex'));
  const hb = Buffer.from(h, 'hex');
  return hb.length === k.length && timingSafeEqual(hb, k);
}

export function createAuth(db) {
  async function newSession(userId) {
    const token = randomBytes(32).toString('base64url');
    await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [sha256(token), userId, Date.now() + SESSION_DAYS * 864e5]);
    return token;
  }
  return {
    async register(username, password) {
      if (typeof username !== 'string' || !/^[A-Za-z0-9_]{3,20}$/.test(username)) throw new HttpError(400, 'Username must be 3-20 letters, numbers or _');
      if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new HttpError(400, 'Password must be at least 8 characters');
      const exists = await db.get('SELECT id FROM users WHERE username_lower = ?', [username.toLowerCase()]);
      if (exists) throw new HttpError(409, 'That username is taken');
      const id = randomUUID();
      await db.run('INSERT INTO users (id, username, username_lower, pass_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        [id, username, username.toLowerCase(), await hashPassword(password), Date.now()]);
      return { token: await newSession(id), user: { id, username } };
    },
    async login(username, password) {
      if (typeof username !== 'string' || typeof password !== 'string') throw new HttpError(400, 'Missing credentials');
      const u = await db.get('SELECT id, username, pass_hash FROM users WHERE username_lower = ?', [username.toLowerCase()]);
      if (!u || !(await verifyPassword(password, u.pass_hash))) throw new HttpError(401, 'Wrong username or password');
      return { token: await newSession(u.id), user: { id: u.id, username: u.username } };
    },
    async logout(token) {
      if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
    },
    /** Express middleware: requires a valid Bearer token, sets req.user. */
    required() {
      return async (req, res, next) => {
        try {
          const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
          if (!m) throw new HttpError(401, 'Please log in');
          const row = await db.get(
            'SELECT u.id, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
            [sha256(m[1])]);
          if (!row || row.expires_at < Date.now()) throw new HttpError(401, 'Session expired, please log in again');
          req.user = { id: row.id, username: row.username };
          req.token = m[1];
          next();
        } catch (e) { next(e); }
      };
    },
  };
}
