# GAME RACE (PolyTrack web build)

**Play: https://qkzp.github.io/game-race/**

An unofficial build of PolyTrack (by Kodub) with its own leaderboard and accounts.

## Accounts and leaderboard

- Press **Log in** (top right on the main menu or a track's screen). An account is just a username and a password.
- There is no password reset.
- Finish a race to post your best time. Each track's screen shows its leaderboard; you can watch or race against other players' runs.
- Runs that used the autopilot (Ctrl+O+P) are never posted.

**Out of the box, accounts and times are saved only in the player's own browser.** To share one leaderboard with everyone, set up the online server below.

## Shared online leaderboard (one-time setup)

GitHub Pages can't store data, so this uses a small Cloudflare Worker with a database. You need a free Cloudflare account and Node.js.

```sh
cd server
npx wrangler login     # opens your browser to sign in to Cloudflare
npx wrangler deploy    # creates the database and publishes the server
```

`deploy` prints an address ending in `.workers.dev`. Put it in [leaderboard-config.js](leaderboard-config.js), then commit and push:

```js
window.LEADERBOARD_SERVER = "https://polytrack-leaderboard.YOUR-NAME.workers.dev";
```

If `deploy` asks for a `database_id`, run `npx wrangler d1 create polytrack-leaderboard` and add the id it prints under `database_name` in [server/wrangler.toml](server/wrangler.toml).

Players who made an account before this can create it again with the same username and password. Their saved best for a track is uploaded when they open that track's leaderboard.

## Limits

- Times are not re-checked by the server (they show as "Pending"), so a determined player could fake one.
- The password never leaves the browser, but use one you don't use elsewhere.
- Multiplayer and Track of the Week still use the original game's servers and may not work from this address.

## Files

| File | What it does |
| --- | --- |
| `leaderboard.js` | Login screen, and sends the game's leaderboard requests to our rules |
| `leaderboard-core.js` | Account and ranking rules, shared by browser and server |
| `leaderboard-config.js` | Server address (empty = browser only) |
| `server/` | The online server |
