# Fourth & Goal: Playoff Pool (2026–27)

Anyone with the link can join with a **name + 4-digit PIN**, then:

- **Full bracket** (all 11 games): picks lock at the first kickoff, Fri Dec 18, 6 PM MT. Points 1-2-4-8 by round, **×2** (56 max).
- **Round-by-round**: once a matchup is set, pick the winner before that game kicks off. Points 1-2-4-8 (28 max).
- **Total** = bracket + round points (84 max). Ties go to whoever has more bracket points.

Brackets stay hidden until the first kickoff. Each round pick is revealed when its game kicks off.
Late joiners can still play the round picks.

## Running the pool (you)
- Open `https://YOUR-SITE/#admin` and enter your admin password.
- After each game, tap the winner and press **Save results**. New matchups open for round picks right away.
- Under **Entries**, you can reset a forgotten PIN or remove a duplicate.

## Deploying on Render
1. **Put these files in a GitHub repo.** On github.com, click **New repository** (private is fine), then **uploading an existing file**, and drag in everything in this folder.
2. **In Render, click New → Blueprint** and choose that repo. Render reads `render.yaml` and creates:
   - `playoff-pool`, the website
   - `playoff-pool-db`, a Postgres database, which is connected automatically

   When asked for **ADMIN_PASSWORD**, choose one with at least 6 characters.
3. **Upgrade the database before it expires.** Free Render databases expire 30 days after you create them, and the pool runs through Jan 25. In Render, open `playoff-pool-db` → **Settings**, change the instance type to the smallest paid plan, and do it before day 30.
   - Free alternative: create a free Postgres database at neon.tech. Paste its connection string as `DATABASE_URL` on the `playoff-pool` service, then delete the Render database.
4. **(Optional) Use your own address.** On `playoff-pool`, go to **Settings → Custom Domains** and add `pool.anthonydressen.com`. Render then shows a CNAME record. Add it in Cloudflare under DNS for anthonydressen.com.

Notes
- Free Render web services go to sleep when idle, so the first visit after a quiet spell can take up to a minute to load.
- If the schedule changes, edit the kickoff times in `GAMES` at the top of `server.js`.
- To run locally, use `npm install` then `npm start`. Without `DATABASE_URL`, entries are saved to `pool-data.json`.
