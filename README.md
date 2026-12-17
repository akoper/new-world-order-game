# New World Order

An online multiplayer strategy board game. 2–5 players each lead a large nation on a randomly
generated hex globe, alongside dozens of small computer-controlled countries. Each turn is one
year. You split your budget between economy, welfare, technology, military, diplomacy,
espionage, culture and natural resources. See [DESIGN.md](DESIGN.md) for the rules.

## Run it on your computer

Requires Node.js 22.13 or newer.

```
npm install
npm start
```

Open http://localhost:8080 and create an account. Then create a game. To play alone, keep
**"Fill empty seats with computer players"** checked and press **Start game**. To test
multiplayer on one computer, open a second browser (or a private window) and log in as a
second user.

Local data goes in `data/game.db`, a SQLite file. Delete that file to start fresh.

To play a whole game with bots in every seat (for testing or tuning balance):

```
node tools/simulate.js 4 123          # players, seed, [land low|normal|high], [aiDensity few|normal|many]
```

## Project layout

| Path | What it is |
|---|---|
| `shared/` | Hex math and rules/constants used by both the server and the browser |
| `server/game/mapgen.js` | Random world generation and fairness checks |
| `server/game/engine.js` | Turn resolution: economy, diplomacy, espionage, battles, revolutions, victory |
| `server/game/ai.js` | Computer countries and bots |
| `server/game/core.js` | Finances and authoritative order validation |
| `server/game/view.js` | What each player is allowed to see (fog of war) |
| `server/games.js` | Game lifecycle: lobby, start, turns, saving every turn |
| `server/db.js` | SQLite locally, PostgreSQL (Cloud SQL) in production |
| `public/` | The browser client (plain JavaScript, canvas map) |

## Security / anti-cheating

- **The server is the only authority.** The browser sends *orders*. The server checks every
  one of them (unit counts, adjacency, budget, targets) and rejects anything illegal.
- **The full game state never leaves the server.** Each player gets a view built just for
  them (`view.js`). Other players' treasury, budget, orders, spies and exact stats are left
  out. So are units you can't see (fog of war). Reading the network traffic shows nothing
  beyond what the screen already shows.
- **Dice are rolled on the server** from a secret per-game seed that is never sent to clients.
- Passwords are hashed with scrypt. Session tokens are random, and only their hashes are
  stored. Login is rate-limited. The page uses a strict Content-Security-Policy. All
  user-entered names are escaped.
- The database is never exposed to the internet. Only the server talks to it.
- In production, Cloud Run serves everything over HTTPS.

## Deploy to Google Cloud Platform

The plan: **Cloud Run** runs the container, and **Cloud SQL for PostgreSQL** stores the
data. The server is stateless (every turn is saved in the database), so Cloud Run can scale
it to several instances.

```bash
# one-time setup
gcloud config set project YOUR_PROJECT_ID
gcloud services enable run.googleapis.com sqladmin.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com

# database
gcloud sql instances create nwo-db --database-version=POSTGRES_16 --tier=db-f1-micro --region=us-central1
gcloud sql databases create nwo --instance=nwo-db
gcloud sql users create nwo --instance=nwo-db --password='CHOOSE_A_STRONG_PASSWORD'

# keep the connection string in Secret Manager
printf 'postgresql://nwo:CHOOSE_A_STRONG_PASSWORD@/nwo?host=/cloudsql/YOUR_PROJECT_ID:us-central1:nwo-db' | \
  gcloud secrets create nwo-database-url --data-file=-

# build and deploy (run from this folder)
gcloud run deploy nwo --source . --region=us-central1 --allow-unauthenticated \
  --add-cloudsql-instances=YOUR_PROJECT_ID:us-central1:nwo-db \
  --set-secrets=DATABASE_URL=nwo-database-url:latest
```

(The Cloud Run service account needs the *Cloud SQL Client* and *Secret Manager Secret
Accessor* roles.) The tables are created automatically the first time the server starts.

Turns advance whenever a player's browser checks in (every 3 seconds while the game is
open), so a game with nobody connected simply waits. For games with long turn timers, you
could add Cloud Scheduler to ping the server.

## Not built yet

- **Payments (entry fee).** The plan is Stripe Checkout. Joining a game would create a
  Checkout session, and a Stripe webhook would mark the seat as paid
  (`seats.paid` is already in the database). Taking money also has legal and tax
  implications that need checking first.
- Email verification and password reset.
- Chat and negotiation between players, and peace treaties.
- A replay viewer. Every turn's full state and every country's orders are already saved in
  the `snapshots` and `orders` tables.
