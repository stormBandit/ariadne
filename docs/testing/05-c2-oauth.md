# Testing C2: Google sign-in and YouTube analytics

Branch `feat/c2-oauth` (built on `phase/c1-p1-planner`).

Sign-in is **opt-in**. Until you add Google values to `.dev.vars`, the app works exactly as before: no login,
one user. Part A checks that. Parts B to F need a free Google Cloud OAuth client, which only you can create.

Nothing here has been run against real Google. Everything was tested against a mock, so the steps marked
**(first real run)** are the ones most likely to turn something up.

## Setup

From `/Users/daltongraff/Desktop/Projects/ariadne`:

```bash
cp -R .wrangler .wrangler-backup-before-c2     # back up your local database first
git fetch origin
git switch --detach origin/feat/c2-oauth
npx wrangler d1 execute ariadne --local --file=scripts/c2-oauth.sql
npm run dev
```

The script only adds new tables and is safe to run again. If your local database has never had the earlier
upgrades, run `scripts/c1-tenancy.sql` (once only) and `scripts/p1-planner.sql` first.

Open http://localhost:8787. Use `localhost`, not `127.0.0.1`, or Google sign-in will refuse the address.

## A. Sign-in off (before touching Google)

- [ ] The dashboard loads with your videos, with no login and no "Account" link in the top bar.
- [ ] Open a video, add a keyword, then remove it. Both work as before.
- [ ] Planner loads and you can create and delete a plan.
- [ ] http://localhost:8787/auth/status shows `{"enabled":false}`.

## B. Create the Google OAuth client (free, you do every step)

No card or billing account is needed for any of this. Google moves these menus around, so names may differ a bit.

- [ ] 1. Go to https://console.cloud.google.com and pick the project that already holds your YouTube API key
      (or create one).
- [ ] 2. **APIs & Services > Library**: search for and **Enable** each of **YouTube Data API v3**,
      **YouTube Analytics API** and **YouTube Reporting API**.
- [ ] 3. Open **Google Auth Platform** (https://console.cloud.google.com/auth/overview). If it says
      "Get started": app name `Ariadne`, your support email, audience **External**, your contact email, then
      accept Google's policy (read it; that agreement is yours to make).
- [ ] 4. **Audience**: leave publishing status as **Testing**. Under **Test users**, add the Google account you
      sign in with, and any other account that manages the channel.
- [ ] 5. **Data Access > Add or remove scopes**: add `openid`, `.../auth/userinfo.email`,
      `.../auth/yt-analytics.readonly` and `.../auth/youtube.readonly`. All are read-only. Save.
- [ ] 6. **Clients > Create client**: type **Web application**, name `Ariadne local`. Under
      **Authorized redirect URIs** add exactly `http://localhost:8787/auth/callback`. Create.
- [ ] 7. Copy the **Client ID** and **Client secret** straight away (the secret may only be shown once).
- [ ] 8. In a terminal, run `openssl rand -base64 32` and copy the result. This is the key that encrypts your
      stored Google token.
- [ ] 9. Add these lines to `/Users/daltongraff/Desktop/Projects/ariadne/.dev.vars`, keeping the
      `YOUTUBE_API_KEY` line that is already there:

```
GOOGLE_CLIENT_ID=paste-client-id
GOOGLE_CLIENT_SECRET=paste-client-secret
OWNER_EMAIL=the-address-you-sign-in-with
TOKEN_ENC_KEY=paste-the-openssl-output
```

`.dev.vars` is in `.gitignore`. Never commit it or paste these values into a chat or an issue.

- [ ] 10. Stop `npm run dev` (Ctrl+C) and start it again.

**Know this:** while the app is in "Testing", Google expires the YouTube connection after **7 days**. When that
happens the Account page says so and you click **Reconnect YouTube**. Making it permanent means publishing the
app and going through Google's verification, which is a go-live task.

## C. Sign in

- [ ] http://localhost:8787 now goes to a **Sign in** page.
- [ ] **(first real run)** Click **Sign in with Google** and choose the `OWNER_EMAIL` account. Choose your personal
      account here, not a Brand Account. Google may warn that the app is unverified; continue.
- [ ] You land on the dashboard with all your existing videos, and there is now an **Account** link.
- [ ] Closed sign-up: open a private window and sign in with a different Google account (add it as a test user
      first, or Google blocks it before Ariadne sees it). You see "That Google account does not have access."
- [ ] In that private window, http://localhost:8787/api/content shows `{"error":"sign in required"}`.
- [ ] Back in your window: **Account > Sign out** returns to the sign-in page. The Back button and
      a reload do not bring your data back.
- [ ] Sign in again.

Optional, second user: add `ALLOWED_EMAILS=other@address` to `.dev.vars`, restart, and sign in as that account in
the private window. It should see an empty dashboard, none of your videos or plans. Remove the line and restart;
its next click should be refused.

## D. Connect YouTube and backfill

- [ ] **(first real run)** **Account > Connect YouTube**. Pick the account or **Brand Account** that owns
      The Nomadic Sweethearts, and leave both permissions ticked.
- [ ] If you pick a different channel, you get "That is not the channel this Ariadne is set up for" and nothing
      is saved.
- [ ] You return to the Account page and it starts by itself: "Importing your video history…", then
      "Reading impression reports…", then "Sync finished". Keep the page open. Allow about a minute per few
      hundred videos.
- [ ] The dashboard shows any older public or unlisted videos that were missing before. Your links, keywords,
      tests and plans are unchanged.
- [ ] Views, watch hours, average view duration and subscriber change are filled in for the last 28 days.
- [ ] Impressions and CTR are probably **blank** this first time. That is expected (see E).
- [ ] Untick one permission on a reconnect: you should see "Both YouTube permissions are needed".

## E. Two or three days later: impressions and CTR

YouTube only starts producing impression reports once Ariadne has asked for them. The first ones can take 48
hours, and reach back 30 days.

- [ ] **(first real run)** Come back after two days, open **Account** and click **Sync analytics**.
- [ ] Impressions and CTR are filled in, and the channel line shows how many days of data it covers.
- [ ] **Compare with YouTube Studio** (Analytics, custom date range matching the dates on the Account page) for
      three videos. Views and CTR should be close. **If CTR is 100 times too big or too small, tell me**: Google's
      documentation does not say whether its CTR column is 0.05 or 5 for 5%, and Ariadne guesses from the values.
- [ ] Click **Sync analytics** again straight away: no duplicate rows.
- [ ] On a phone width (narrow the window to about 375px) the buttons wrap and the table scrolls sideways.

## F. Errors and disconnecting

- [ ] Turn Wi-Fi off and click **Sync analytics**: a readable "Sync failed: Could not reach Google…" message.
- [ ] Remove Ariadne at https://myaccount.google.com/permissions, then **Sync analytics**: it asks you to connect
      again. Reconnect.
- [ ] Delete the `OWNER_EMAIL` line and restart: the app is **locked**, not open, and the sign-in page names the
      missing setting. Put it back.
- [ ] Do this last: **Disconnect**, confirm. The analytics table empties; your videos and notes remain. Note that
      older impression history may not be recoverable after this.
- [ ] To go back to no sign-in, delete the four Google lines from `.dev.vars` and restart. Signing in is then off
      and everything shows as the single user again.

## What I did and did not verify

Verified: the automated tests (mock Google); in a real browser with made-up data: the sign-in page, the Account
page at desktop and 375px, the "connect again" state, the disconnect dialog, sign-out, and the dashboard with
sign-in off; on the local server: redirects, the 401, cross-site writes refused, and the upgrade script run twice
on a database from the base branch.

Not verified: anything against real Google (the consent screens, the Brand Account picker, real API responses, the
CTR scale, how long the first reports take), the daily cron on a real deploy, and behaviour in Safari.

## Choices I made where the spec was silent (please confirm)

1. **Two separate Google steps:** sign-in (who you are), then Connect YouTube (read-only access, where you can
   pick a Brand Account).
2. **Sign-up is closed.** Only `OWNER_EMAIL` and addresses in `ALLOWED_EMAILS` can sign in. The first Google
   account that signs in as owner stays bound to the existing data; to move it to a different Google account,
   run `npx wrangler d1 execute ariadne --local --command "DELETE FROM users WHERE user_id = 'dalton'"`.
3. `youtube.readonly` is requested as well as the analytics scope, because Google requires it for analytics
   queries.
4. Numbers are **rolling 28-day** windows ending three days ago (YouTube's data lags). Daily impression data is
   kept, so CTR Health can offer other date ranges.
5. Analytics sync **daily** (PLAN.md said weekly): impression reports expire after 30 to 60 days and a daily run
   is cheap. Cron does not run under `npm run dev`; use the button.
6. **Disconnect deletes the analytics** it collected (Google's API policies require deleting data on revocation).
7. The backfill **skips private videos**, including scheduled ones: the existing sync reads with an API key,
   cannot see them, and would mark them "live". Showing scheduled videos is still to do.
8. Sessions last 30 days.
9. Per-video "last synced" is on the Account page; it is not yet on the video detail page.
10. YouTube's per-video report returns at most 200 videos by views. Videos beyond that get impressions but no
    view stats.
