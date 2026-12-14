// Fourth & Goal — College Football Playoff pool (2026–27)
// Anyone can enter with a name + 4-digit PIN: a full bracket before the first kickoff,
// plus round-by-round picks on each game until it kicks off. Bracket points count double.
const express = require('express')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

// ---------- Tournament setup (edit here if the schedule changes) ----------
const TEAMS = ['', 'Georgia', 'Utah', 'Notre Dame', 'Wake Forest', 'Texas', 'Tennessee', 'Miami', 'BYU', 'Indiana', 'Texas Tech', 'Iowa', 'Boise State']
// Game order: 0-3 first round, 4-7 quarterfinals, 8-9 semifinals, 10 final.
// Kickoffs in UTC (ET + 5h). Semifinal bowls aren't tied to a matchup yet, so both lock at the first semifinal.
const GAMES = [
  { name: 'First round · Provo', kickoff: '2026-12-19T01:00:00Z' },        // 9 Indiana at 8 BYU, Fri 8 PM ET
  { name: 'First round · Austin', kickoff: '2026-12-19T20:30:00Z' },       // 12 Boise State at 5 Texas, Sat 3:30 PM ET
  { name: 'First round · Miami Gardens', kickoff: '2026-12-20T00:30:00Z' },// 10 Texas Tech at 7 Miami, Sat 7:30 PM ET
  { name: 'First round · Knoxville', kickoff: '2026-12-19T17:00:00Z' },    // 11 Iowa at 6 Tennessee, Sat noon ET
  { name: 'Peach Bowl', kickoff: '2027-01-01T21:00:00Z' },                 // 1 Georgia vs 8/9 winner
  { name: 'Rose Bowl', kickoff: '2027-01-02T01:00:00Z' },                  // 4 Wake Forest vs 5/12 winner
  { name: 'Fiesta Bowl', kickoff: '2026-12-31T00:30:00Z' },                // 2 Utah vs 7/10 winner
  { name: 'Cotton Bowl', kickoff: '2027-01-01T17:00:00Z' },                // 3 Notre Dame vs 6/11 winner
  { name: 'Semifinal', kickoff: '2027-01-15T00:30:00Z' },
  { name: 'Semifinal', kickoff: '2027-01-15T00:30:00Z' },
  { name: 'National Championship', kickoff: '2027-01-26T00:30:00Z' }
]
// ESPN team ids, same order as TEAMS (used to read final scores automatically).
const ESPN_IDS = [null, '61', '254', '87', '154', '251', '2633', '2390', '252', '84', '2641', '2294', '68']
const POINTS = [1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 8]
const BRACKET_WEIGHT = 2, ROUND_WEIGHT = 1
const BRACKET_LOCK = Math.min(...GAMES.map(g => Date.parse(g.kickoff)))
const pairs = p => [[8, 9], [5, 12], [7, 10], [6, 11], ...[1, 4, 2, 3].map((s, i) => [s, p[i]]), [p[4], p[5]], [p[6], p[7]], [p[8], p[9]]]

const now = () => (process.env.FAKE_NOW ? Date.parse(process.env.FAKE_NOW) : Date.now())
const started = i => now() >= Date.parse(GAMES[i].kickoff)
const isTeam = t => Number.isInteger(t) && t >= 1 && t <= 12
// A full bracket: 11 picks, each one of the two teams that bracket sends to that game.
const validBracket = p => Array.isArray(p) && p.length === 11 && p.every((t, i) => isTeam(t) && pairs(p)[i].includes(t))
// Results may be partial: a game is filled only once both its teams are known.
const validResults = r => Array.isArray(r) && r.length === 11 && r.every((t, i) => t === 0 || (isTeam(t) && !pairs(r)[i].includes(0) && pairs(r)[i].includes(t)))
const matchup = (results, i) => { const a = pairs(results)[i]; return a.includes(0) ? null : a }

// ---------- Storage: Postgres when DATABASE_URL is set, else a local JSON file ----------
function fileStore(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return { entries: {}, results: Array(11).fill(0) } } }
  const write = d => { fs.writeFileSync(file + '.tmp', JSON.stringify(d)); fs.renameSync(file + '.tmp', file) }
  return {
    async init() {},
    async entries() { return Object.values(read().entries) },
    async get(key) { return read().entries[key] || null },
    async put(e) { const d = read(); d.entries[e.key] = e; write(d) },
    async del(key) { const d = read(); delete d.entries[key]; write(d) },
    async results() { return read().results },
    async setResults(r) { const d = read(); d.results = r; write(d) }
  }
}
function pgStore(url) {
  const { Pool } = require('pg')
  const pool = new Pool({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } })
  const row = r => r && { key: r.key, name: r.name, salt: r.salt, hash: r.hash, bracket: r.bracket, rounds: r.rounds || {}, created: r.created }
  return {
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS pool_entries (key text PRIMARY KEY, name text NOT NULL, salt text NOT NULL, hash text NOT NULL, bracket jsonb, rounds jsonb NOT NULL DEFAULT '{}', created bigint NOT NULL)`)
      await pool.query(`CREATE TABLE IF NOT EXISTS pool_kv (k text PRIMARY KEY, v jsonb NOT NULL)`)
    },
    async entries() { return (await pool.query('SELECT * FROM pool_entries')).rows.map(row) },
    async get(key) { return row((await pool.query('SELECT * FROM pool_entries WHERE key=$1', [key])).rows[0]) },
    async put(e) {
      await pool.query(`INSERT INTO pool_entries (key,name,salt,hash,bracket,rounds,created) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (key) DO UPDATE SET name=$2,salt=$3,hash=$4,bracket=$5,rounds=$6`,
        [e.key, e.name, e.salt, e.hash, JSON.stringify(e.bracket), JSON.stringify(e.rounds), e.created])
    },
    async del(key) { await pool.query('DELETE FROM pool_entries WHERE key=$1', [key]) },
    async results() { const r = (await pool.query(`SELECT v FROM pool_kv WHERE k='results'`)).rows[0]; return r ? r.v : Array(11).fill(0) },
    async setResults(r) { await pool.query(`INSERT INTO pool_kv (k,v) VALUES ('results',$1) ON CONFLICT (k) DO UPDATE SET v=$1`, [JSON.stringify(r)]) }
  }
}
const store = process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : fileStore(process.env.DATA_FILE || path.join(__dirname, 'pool-data.json'))

// ---------- Entries, PINs, scoring ----------
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'_-]{0,23}$/u
const keyOf = name => name.trim().replace(/\s+/g, ' ').toLowerCase()
const hashPin = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString('hex')
const fails = new Map() // key -> {n, until}: slows down PIN guessing
function checkPin(e, pin) {
  const f = fails.get(e.key)
  if (f && f.n >= 8 && now() < f.until) return 'Too many wrong PINs. Try again in 15 minutes.'
  const ok = crypto.timingSafeEqual(Buffer.from(hashPin(String(pin), e.salt), 'hex'), Buffer.from(e.hash, 'hex'))
  if (ok) { fails.delete(e.key); return null }
  const n = (f && now() < f.until ? f.n : 0) + 1
  fails.set(e.key, { n, until: now() + 15 * 60e3 })
  return 'That PIN doesn’t match this name.'
}
function score(e, results) {
  let bracket = 0, rounds = 0
  results.forEach((t, i) => {
    if (!t) return
    if (e.bracket && e.bracket[i] === t) bracket += POINTS[i] * BRACKET_WEIGHT
    if (e.rounds && e.rounds[i] === t) rounds += POINTS[i] * ROUND_WEIGHT
  })
  return { bracketPts: bracket, roundPts: rounds, total: bracket + rounds }
}
// What everyone may see about an entry: picks only once they can no longer change.
function publicEntry(e, results) {
  const locked = now() >= BRACKET_LOCK
  const rounds = {}
  for (const [i, t] of Object.entries(e.rounds || {})) if (started(+i)) rounds[i] = t
  return { name: e.name, hasBracket: !!e.bracket, bracket: locked ? e.bracket : null, rounds, champion: locked && e.bracket ? e.bracket[10] : null, ...score(e, results) }
}
const own = e => ({ name: e.name, bracket: e.bracket, rounds: e.rounds || {} })

// ---------- Automatic results from ESPN ----------
// For every game that has kicked off with no winner yet, read ESPN's scoreboard for that day and
// record the winner once the game is final. A winner entered by the admin is never overwritten.
const ESPN_BASE = process.env.ESPN_BASE || 'https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard'
const auto = { on: process.env.AUTO_RESULTS !== 'off', lastCheck: 0, lastUpdate: 0, lastError: '' }
const etDay = ms => new Date(ms - 5 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '')
let syncing = null
async function syncResults() {
  if (!auto.on) return
  if (syncing) return syncing
  syncing = (async () => {
    const days = {}
    const scoreboard = async day => {
      if (!days[day]) {
        const r = await fetch(ESPN_BASE + '?dates=' + day + '&limit=300', { signal: AbortSignal.timeout(10000) })
        if (!r.ok) throw new Error('ESPN answered ' + r.status)
        days[day] = (await r.json()).events || []
      }
      return days[day]
    }
    try {
      const results = (await store.results()).slice()
      let changed = false
      for (let i = 0; i < 11; i++) { // in order: a winner can set up the next game's matchup
        if (results[i] || !started(i)) continue
        const m = matchup(results, i); if (!m) continue
        const want = m.map(t => ESPN_IDS[t]).sort().join()
        const ko = Date.parse(GAMES[i].kickoff)
        let winner = 0
        for (const day of [etDay(ko), etDay(ko + 864e5)]) { // also the next day, in case of a delay
          for (const e of await scoreboard(day)) {
            const c = e.competitions && e.competitions[0], teams = c ? c.competitors || [] : []
            if (teams.map(x => String(x.team && x.team.id)).sort().join() !== want) continue
            if (!(e.status && e.status.type && e.status.type.completed)) continue
            const w = teams.find(x => x.winner === true)
            if (w) winner = ESPN_IDS.indexOf(String(w.team.id))
          }
          if (winner) break
        }
        if (winner > 0 && m.includes(winner)) { results[i] = winner; changed = true }
      }
      if (changed) {
        const fresh = await store.results() // the admin may have saved meanwhile: fill only empty games
        const merged = fresh.map((t, i) => t || results[i])
        if (validResults(merged)) { await store.setResults(merged); auto.lastUpdate = now(); console.log('ESPN results updated:', merged.join(',')) }
      }
      auto.lastError = ''
    } catch (err) { auto.lastError = String(err.message || err); console.error('ESPN check failed:', auto.lastError) }
    auto.lastCheck = now()
  })().finally(() => { syncing = null })
  return syncing
}
// Is any game past kickoff still missing a winner?
async function pending() { const r = await store.results(); return GAMES.some((g, i) => started(i) && !r[i] && matchup(r, i)) }
async function maybeSync() { if (auto.on && Date.now() - lastSyncWall > 120e3 && await pending()) { lastSyncWall = Date.now(); await syncResults() } }
let lastSyncWall = 0

// ---------- API ----------
const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '20kb' }))
app.use(express.static(path.join(__dirname, 'public')))
const fail = (res, msg, code = 400) => res.status(code).json({ error: msg })
// Writes are serialized so two saves to the same entry can't interleave.
let chain = Promise.resolve()
const serial = fn => (req, res) => { chain = chain.then(() => fn(req, res)).catch(err => { console.error(err); if (!res.headersSent) fail(res, 'Server error. Try again.', 500) }); return chain }
const get = fn => (req, res) => fn(req, res).catch(err => { console.error(err); fail(res, 'Server error. Try again.', 500) })

app.get('/api/state', get(async (req, res) => {
  await Promise.race([maybeSync().catch(() => {}), new Promise(r => setTimeout(r, 4000))]) // a visit also checks ESPN, but never waits long
  const results = await store.results()
  const list = (await store.entries()).map(e => publicEntry(e, results)).sort((a, b) => b.total - a.total || b.bracketPts - a.bracketPts || a.name.localeCompare(b.name))
  res.set('Cache-Control', 'no-store').json({
    now: now(), bracketLock: BRACKET_LOCK, teams: TEAMS, points: POINTS, weights: { bracket: BRACKET_WEIGHT, rounds: ROUND_WEIGHT },
    games: GAMES.map((g, i) => ({ name: g.name, kickoff: Date.parse(g.kickoff), started: started(i), matchup: matchup(results, i), winner: results[i] || 0 })),
    results, auto: { on: auto.on, lastCheck: auto.lastCheck, lastUpdate: auto.lastUpdate, error: auto.lastError }, entries: list
  })
}))

// Sign in or create. A new name creates an entry; an existing name needs its PIN.
app.post('/api/login', serial(async (req, res) => {
  const name = String(req.body.name || '').trim().replace(/\s+/g, ' '), pin = String(req.body.pin || '')
  if (!NAME.test(name)) return fail(res, 'Use 1–24 letters or numbers for your name.')
  if (!/^\d{4}$/.test(pin)) return fail(res, 'Your PIN is 4 digits.')
  const key = keyOf(name), e = await store.get(key)
  if (e) { const err = checkPin(e, pin); return err ? fail(res, err, 403) : res.json({ created: false, entry: own(e) }) }
  if (!req.body.create) return res.status(404).json({ error: 'No entry with that name yet.', canCreate: true })
  const salt = crypto.randomBytes(16).toString('hex')
  const entry = { key, name, salt, hash: hashPin(pin, salt), bracket: null, rounds: {}, created: now() }
  await store.put(entry)
  res.json({ created: true, entry: own(entry) })
}))
async function authed(req, res) {
  const name = String(req.body.name || ''), e = await store.get(keyOf(name))
  if (!e) { fail(res, 'Sign in again.', 401); return null }
  const err = checkPin(e, String(req.body.pin || ''))
  if (err) { fail(res, err, 403); return null }
  return e
}
app.post('/api/bracket', serial(async (req, res) => {
  const e = await authed(req, res); if (!e) return
  if (now() >= BRACKET_LOCK) return fail(res, 'Brackets locked at the first kickoff.')
  if (!validBracket(req.body.bracket)) return fail(res, 'Pick a winner for all 11 games.')
  e.bracket = req.body.bracket.slice(); await store.put(e)
  res.json({ entry: own(e) })
}))
app.post('/api/round', serial(async (req, res) => {
  const e = await authed(req, res); if (!e) return
  const i = req.body.game, t = req.body.team
  if (!Number.isInteger(i) || i < 0 || i > 10) return fail(res, 'Unknown game.')
  if (started(i)) return fail(res, 'That game has already kicked off.')
  const m = matchup(await store.results(), i)
  if (!m) return fail(res, 'That matchup isn’t set yet.')
  if (t !== 0 && !m.includes(t)) return fail(res, 'Pick one of the two teams.')
  e.rounds = { ...(e.rounds || {}) }
  if (t) e.rounds[i] = t; else delete e.rounds[i]
  await store.put(e)
  res.json({ entry: own(e) })
}))

// ---------- Admin (ADMIN_PASSWORD) ----------
function admin(req, res) {
  const pw = process.env.ADMIN_PASSWORD || ''
  const given = String(req.body.password || '')
  const ok = pw.length >= 6 && given.length === pw.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pw))
  if (!ok) fail(res, pw ? 'Wrong admin password.' : 'Set ADMIN_PASSWORD on the server first.', 403)
  return ok
}
app.post('/api/admin/check', (req, res) => { if (admin(req, res)) res.json({ ok: true }) })
app.post('/api/admin/results', serial(async (req, res) => {
  if (!admin(req, res)) return
  const r = req.body.results
  if (!validResults(r)) return fail(res, 'Those results don’t fit the bracket.')
  await store.setResults(r.slice()); res.json({ ok: true })
}))
app.post('/api/admin/remove', serial(async (req, res) => {
  if (!admin(req, res)) return
  await store.del(keyOf(String(req.body.name || ''))); res.json({ ok: true })
}))
app.post('/api/admin/pin', serial(async (req, res) => {
  if (!admin(req, res)) return
  const e = await store.get(keyOf(String(req.body.name || ''))), pin = String(req.body.pin || '')
  if (!e) return fail(res, 'No entry with that name.')
  if (!/^\d{4}$/.test(pin)) return fail(res, 'New PIN must be 4 digits.')
  e.salt = crypto.randomBytes(16).toString('hex'); e.hash = hashPin(pin, e.salt); fails.delete(e.key)
  await store.put(e); res.json({ ok: true })
}))

const port = process.env.PORT || 3000
store.init().then(() => app.listen(port, () => {
  setInterval(() => { maybeSync().catch(() => {}) }, 5 * 60e3)
  maybeSync().catch(() => {})
  console.log('Playoff pool on port ' + port + (process.env.DATABASE_URL ? ' (Postgres)' : ' (local file — entries reset on Render restarts; set DATABASE_URL)') + (auto.on ? ' · ESPN results on' : ''))
}))
  .catch(err => { console.error('Could not start:', err); process.exit(1) })
