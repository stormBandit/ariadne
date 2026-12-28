# Spike IG0 — Instagram Analytics

Date: 2026-12-28. Docs research only: **no live Meta API call was made**, no account or app was created, and no
`IG_*` variables exist in `.dev.vars`. Nothing below is a test result unless it says so.

## Summary

**Login route: cannot be chosen yet.** Go for the route-independent parts of IG1; no decision on the route until
the probe has run.

- **Do not build on Instagram Login.** Meta's migration guide says newly created apps cannot set it up [MIG].
  Other Meta pages still show it in the dashboard [UC] [CREATE], so check what your new app actually offers.
- **Spike first with Facebook Login** (Page-linked). It has the fewest setup requirements and it is the only route
  whose story-listing endpoint is documented [STORIES].
- **Then try Unified Login**, which Meta recommends for new apps [OVR] and where new features ship [MIG]. Lean
  towards it for the product only if both of these hold:
  1. `GET /<IG_ID>/stories` works with its token (not documented for it).
  2. The messaging permission can be left out. The docs say a default configuration **always includes**
     `instagram_manage_messages` [U-START] [MIG]. Ariadne has no messaging feature, and App Review rejects
     permissions an app does not use [REVIEW].

| Route | Needs | Main cost to a creator | Story listing documented |
|---|---|---|---|
| Facebook Login | Page linked to the IG account | Has to have and link a Page | Yes |
| Unified Login | Business portfolio, HTTPS redirect URL | Picks a portfolio; possible forced messaging permission | No |
| Instagram Login | An existing app (per [MIG]) | Lowest | No |

**You do next** (details in "Setup steps"): register as a Meta developer, create the app, get a token, run
`scripts/spikes/ig0-probe.mjs`, and report which API setup tabs the dashboard showed.

## IG0 checks

"Confirmed by docs" means the documentation describes it. Each pass condition still has to be met live.

| IG0 check | Facebook Login | Unified Login | Instagram Login |
|---|---|---|---|
| Get a token and read the account | confirmed by docs [F-START] | confirmed by docs [U-START] | confirmed by docs for existing apps [I-START]; contradicted by docs for new apps [MIG] |
| List live stories (`GET /<IG_ID>/stories`) | confirmed by docs [STORIES] | docs unclear | docs unclear |
| Story insights incl. navigation: endpoint and metric | confirmed by docs [MI] | confirmed by docs [MI] | confirmed by docs [MI] |
| Story numbers close to in-app numbers | needs live test | needs live test | needs live test |
| Reel, feed, account insights; `reels_skip_rate` exists | confirmed by docs [MI] [AI] | confirmed by docs [MI] [AI] | confirmed by docs [MI] [AI], fewer metrics |
| Written table of app vs API numbers | needs live test | needs live test | needs live test |
| OAuth redirect to `localhost` over http | docs unclear (see below) | contradicted by docs: HTTPS required [U-START] | docs unclear: not mentioned [I-LOGIN] |

Why story listing is "docs unclear" outside Facebook Login: the Stories reference lists only a Facebook User
token with `instagram_basic` and `pages_read_engagement`, on `graph.facebook.com` [STORIES]. The IG User page
lists the `stories` edge without saying which setups support it [IGUSER].

`localhost`: a 2018 Meta blog says http `localhost` is allowed while an app is in development mode [BLOG2018].
Current docs say to use HTTPS and that Strict Mode (exact redirect match) is required [FBSEC]; none of the current
pages I read mentions `localhost`.

## Current facts

### Version, hosts, scopes

| Item | Current docs | Source |
|---|---|---|
| Graph API version | v27.0 | [MI] [AI] |
| Facebook Login | `graph.facebook.com`; `instagram_basic`, `instagram_manage_insights`, `pages_read_engagement`, plus `pages_show_list` to find the Page. `ads_management` or `ads_read` if the Page role came through Business Manager | [MI] [F-START] |
| Unified Login | `graph.facebook.com`; `instagram_basic`, `instagram_manage_insights` | [MI] [U-PERM] |
| Instagram Login | `graph.instagram.com`; `instagram_business_basic`, `instagram_business_manage_insights` | [MI] |

### Endpoints

| Use | Endpoint | Source |
|---|---|---|
| Account id, Facebook Login | `GET /me/accounts`, then the Page's `instagram_business_account` | [F-START] |
| Account id, Unified | `GET /me/assigned_instagram_accounts` (`/me` is a system user, not the account) | [U-AUTH] |
| Account id, Instagram Login | `GET /me?fields=user_id,username` | [I-START] |
| Posts and Reels | `GET /<IG_ID>/media` (no stories; at most 10,000 recent items) | [MEDIA-EDGE] |
| Stories | `GET /<IG_ID>/stories` (no live video, no reshared stories) | [STORIES] |
| Media insights | `GET /<MEDIA_ID>/insights` | [MI] |
| Account insights | `GET /<IG_ID>/insights` | [AI] |

The `media_product_type` field (reel vs feed vs story) is documented as **Facebook Login only** [MEDIA].

### Metrics by surface [MI]

"FB/U only" means documented as unavailable with Instagram Login.

| Surface | All routes | FB/U only |
|---|---|---|
| Reels | `views`, `reach`, `likes`, `comments`, `shares`, `saved`, `total_interactions`, `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time`, `reels_skip_rate`, `facebook_views`, `crossposted_views` | `reposts`, `viewers`, `total_views`, `total_likes`, `total_comments` |
| Stories | `views`, `reach`, `shares`, `replies`, `navigation`, `follows`, `profile_visits`, `profile_activity`, `total_interactions`, `facebook_views` | `link_clicks`, `reposts`, `viewers`, `total_views`, `total_viewers` |
| Feed | `views`, `reach`, `likes`, `comments`, `shares`, `saved`, `follows`, `profile_visits`, `profile_activity`, `total_interactions`, `facebook_views` | `reposts`, `viewers`, `total_views`, `total_likes`, `total_comments` |

- Breakdowns: `navigation` by `story_navigation_action_type`; `profile_activity` by `action_type`. Asking for a
  breakdown a metric does not support is an error, so request them separately [MI].
- `facebook_views` and `crossposted_views` **throw** if the media was not shared to Facebook [MI].
- `views`, `total_interactions` and `ig_reels_video_view_total_time` are marked "in development";
  `reels_skip_rate` is "estimated and in development" [MI].
- `impressions` is deprecated for media created after 2024-07-02 [MI].

Account metrics [AI]: `views`, `reach`, `accounts_engaged`, `total_interactions`, `likes`, `comments`, `shares`,
`saves`, `replies`, `reposts`, `profile_views`, `profile_links_taps`, `website_clicks`, `follows_and_unfollows`,
`follower_count`, `online_followers`, `follower_demographics`, `engaged_audience_demographics`,
`reached_audience_demographics`. FB/U only: `viewers`, `total_views`, `active_follower_count`,
`follower_demographics_percentage`.

- `follower_count` is **new followers per day** (30 days), not the total. The total is `active_follower_count`
  (FB/U only), or the `followers_count` field on the account.
- Several follower and demographic metrics need 100+ followers; `online_followers` covers 30 days only.

### Story insights: availability and limits

- Available for 24 hours only. An archived story expires at once. A highlighted story may still send webhook data
  after expiry [MI].
- Values under 5 return error `10`, "Not enough viewers for the media to show insights" [MI].
- `replies` is `0` for stories created in Europe or Japan, and excludes replies from users there [MI].
- `story_insights` webhook: listed for Facebook Login and Unified [WHF], but the insights guide says it is only for
  Facebook Login [INS]. Docs conflict. Never available with Instagram Login [MI].
- Webhooks need a Live (published) app and a valid TLS certificate; self-signed is rejected [WHSETUP].

### Data lag and retention

Media metrics lag up to 48h and are kept up to 2 years (stories 24h) [MI]. Account data lags up to 48h [AI], is
kept up to 90 days unless a metric says otherwise [INS] (`viewers`: 200 days [AI]). Missing data comes back as an
empty set, not `0` [MI] [AI].

### Tokens

| Route | Lifetime and refresh | Source |
|---|---|---|
| Instagram Login | Login token 1h, exchanged for 60 days. Dashboard token is 60 days. `GET /refresh_access_token?grant_type=ig_refresh_token` once it is at least 24h old and not expired | [I-START] [I-LOGIN] [I-REFRESH] |
| Facebook Login | User token short-lived (hours); `GET /oauth/access_token?grant_type=fb_exchange_token` gives about 60 days. No `ig_refresh_token` | [FBLONG] |
| Unified | Business Integration System User token. Expiry is set in the configuration and can be never (the default for this token type). Managed by a separate API that needs `business_management` | [U-AUTH] [FLFB] [U-PERM] |

### Rate limits

Calls in a rolling 24h = 4800 x impressions of the account's content in the last 24h, counted per app and user
[OVR] [RATE]. The docs state no minimum.

### Access levels, App Review, going live

- **Standard Access** (default): accounts you own or manage that are added to the app. No App Review [OVR]
  [REVIEW] [MI].
- **Advanced Access** (other people's accounts): App Review **and** Business Verification [OVR] [BIZVER], app in
  Live mode [MODES], at least one successful API call per permission, screencasts, app icon, privacy policy
  [REVIEW]. Live mode also needs a terms of service URL and contact email [BASIC]. An annual Data Use Checkup
  applies [LEVELS].
- "Access Verification" for tech providers is **no longer required** [ACCVER]. [UC] still lists it.
- Data deletion: instructions in the privacy policy are required; a callback is optional [DDEL].
- The Advanced Access list for Instagram Login on the App Review page omits
  `instagram_business_manage_insights` [REVIEW], although [CREATE] lists it.

## Corrections to PLAN.md (Phase IG)

| PLAN.md says | Current docs say |
|---|---|
| Instagram Login is "for existing integrations; simplest for creators" | Stronger: **newly created apps cannot set it up** [MIG]. Conflicts with [UC] and [CREATE] |
| Unified: "has the story webhook" | [WHF] yes, [INS] says Facebook Login only |
| Unified: "eligibility and metric set not checked" | Needs a portfolio-owned app, the messaging/content use case, app admin role, HTTPS redirect and webhook endpoint, professional account [U-START]. Same `instagram_*` permissions and metric pages as Facebook Login [MI] [AI] |
| Unified: only drawback is the business portfolio | Also: `instagram_manage_messages` is always in the default configuration [U-START] [MIG] |
| "One Meta app can hold only one Instagram setup" | True for Instagram Login vs Facebook Login [UC]. But Unified can be added to an existing Instagram Login app [MIG] |
| Listing stories with Instagram Login "probably supported" | Nothing documents it. Treat as unknown [STORIES] |
| Metrics table | Missing `total_interactions`, `facebook_views` on stories and feed, and the FB/U-only metrics (`reposts`, `viewers`, `total_*`, story `link_clicks`) [MI] |
| Account: "follower_count (30 days)" | It counts new followers per day, not the total [AI] |
| "Long-lived tokens last 60 days; refresh weekly" | Instagram and Facebook Login only, and the refresh calls differ. Unified tokens follow the configuration (above) |
| `.dev.vars` holds `IG_APP_ID`, `IG_APP_SECRET` | Facebook Login and Unified use the **Meta** app id and secret; only Instagram Login uses the separate Instagram app id and secret [U-START] |
| Data model: product type (feed/reels/story) | `media_product_type` is documented for Facebook Login only [MEDIA]. May need deriving |
| Compliance list | Add terms of service URL [BASIC]. Deletion callback is optional if instructions are published [DDEL] |
| Placeholder "OAuth redirect to localhost" | Unified requires HTTPS [U-START] |

Confirmed as written: the scopes; v27.0; all metric names listed for Reels; no story link clicks, reposts or
`viewers` and no `story_insights` webhook with Instagram Login; 48h lag, 2-year and 24h retention, error 10 under
5 viewers; 90-day account retention; Standard Access needs no App Review; App Review plus Business Verification
for outside users. The parity gaps (no retention curve, traffic sources, per-Reel follows or follower split) match
the docs in that no such media metric is listed; `follows` is feed and story only.
Also confirmed: Meta recommends Unified Login and ships new features there; Facebook Login has the fuller metric
set, the story webhook, documented story listing, and needs a linked Page.

PLAN.md's Cloudflare limits (cron, subrequests, D1) were not part of this spike and were not checked.

## Setup steps

Steps come from the docs unless marked "not from docs". Dashboard labels change often; if a screen differs, note
what you saw. Creating the app and accepting terms is yours to do.

### Before you start

- The Instagram account is Business or Creator and **public** [CREATE].
- For Facebook Login, the account is linked to your Facebook Page and you can do tasks on that Page [OVR].
- A story that has been live for a few hours with at least 5 viewers, and a Reel and a feed post older than 48h.

### 1. Register and create the app

1. Logged into Facebook, open `https://developers.facebook.com/async/registration`, accept the Platform Terms and
   Developer Policies, and verify your phone and email [REG].
2. Open `https://developers.facebook.com/apps/creation/`, enter a name and contact email [APP].
3. Use case: **Manage messaging & content on Instagram** [APP] [UC]. (An older page says **Other** then
   **Business** and then add the Instagram product [CREATE]; use that only if the use case is not offered.)
4. Business step: connect or create a business portfolio. Unverified is fine for your own accounts. Unified Login
   needs one [APP] [U-START].
5. Open **Use cases > Manage messaging & content on Instagram > Customize**. **Write down which tabs appear:**
   "API setup with Unified login", "... Facebook login", "... Instagram login". This settles the conflict above.
6. Leave the app in Development mode [MODES].

### 2a. Token via Facebook Login (do this first)

1. Choose **API setup with Facebook Login** and add the permissions; also add `instagram_manage_insights` under
   **Permissions and features** [UC].
2. Open `https://developers.facebook.com/tools/explorer` [F-START]. Select your app, ask for a **User** token with
   `instagram_basic`, `instagram_manage_insights`, `pages_show_list`, `pages_read_engagement` (and `ads_read` if
   your Page role comes through Business Manager), and generate it. Choose your Page and Instagram account in the
   dialog. (Explorer control names: not from docs.)
3. The token lasts a few hours at most. Run the probe straight away with `IG_ROUTE=facebook`.

### 2b. Token via Unified Login

1. **API setup with Unified login > Configure your app > Create new configuration** [U-START].
2. **Edit permissions**: add `instagram_manage_insights`; remove everything you can except `instagram_basic`.
   **Record whether `instagram_manage_messages` can be removed.** If there is an expiry choice, pick 60 days.
3. **Use this configuration.** It asks for an HTTPS redirect URL you control. If you cannot get a token without
   one, stop here and report it; do not enter a domain you do not own.
4. **Generate access tokens > Add account**: invite your Instagram account as an **Instagram Tester**, accept on
   instagram.com under **Settings > Website permissions > Apps and websites > Tester Invites** [U-START].
5. **Generate token** and copy it (shown once). Run the probe with `IG_ROUTE=unified`.

### 2c. Token via Instagram Login (only if the tab is offered)

**API setup with Instagram login > Generate access tokens > Add account**, log in, **Generate token** (60 days)
[UC] [I-START]. Run with `IG_ROUTE=instagram`.

### 3. Run the probe

Needs Node 18 or newer, no installs. In a terminal at the repo root:

```sh
printf 'Token: '; read -rs IG_ACCESS_TOKEN; export IG_ACCESS_TOKEN; echo
IG_ROUTE=facebook node scripts/spikes/ig0-probe.mjs
unset IG_ACCESS_TOKEN
```

This keeps the token out of shell history. Do not put it in a file in the repo, a chat or an issue.

- Optional: `IG_USER_ID`, `IG_REEL_ID`, `IG_FEED_ID`, `IG_STORY_ID`, `IG_API_VERSION`.
- It sends GET requests only and writes no files. Ids are masked and captions are not requested.
- Results: `OK`, `EMPTY` (no data, not zero), `TOO-FEW` (under 5 viewers), `ERROR` (code and message), `SKIPPED`.
  Errors for `link_clicks`, `reposts` or `viewers` on Instagram Login, and for `facebook_views` on media not shared
  to Facebook, are expected.
- It picks the oldest live story and the newest Reel and feed post older than 48h.
- Account insights cover the last 24h. Demographics show only a bucket count.
- Tested only against a mocked `fetch`, never against Meta.

Then compare with the Instagram app for the same story, Reel and post. Note the time, because story numbers keep
moving. The output holds real account numbers: **keep it out of this public repo.** Record only pass/fail and which
metrics worked.

### 4. Redirect check (no code needed)

1. In the app's login settings, try saving `http://localhost:8787/api/instagram/callback`, then the `https://`
   form. Record what the dashboard accepts.
2. For an accepted one, open this with your Meta app id and see whether the browser lands on `localhost` with
   `?code=` (the page will fail to load, which is fine):
   `https://www.facebook.com/v27.0/dialog/oauth?client_id=<META_APP_ID>&redirect_uri=<URL>&response_type=code&scope=instagram_basic`
   [MANUAL]. Do not paste the code anywhere.

## What this changes for IG1–IG5

Placement is unchanged: PLAN.md puts Phase IG after C2 and C3 and it needs Phase P `videos`; this spike does not
change what is merged.

| Step | Change |
|---|---|
| IG1 | Make host, token exchange and scopes a per-route setting. Store the route, a variable-length encrypted token, a **nullable** expiry, and for Unified the `config_id` and client business id [U-AUTH]. Plan for HTTPS locally (tunnel or local HTTPS) |
| IG2 | Do not rely on `media_product_type`. Request metrics so that one unsupported metric cannot fail the whole set. Treat empty as NULL. `facebook_views` errors are normal |
| IG3 | Refresh logic depends on the route. Keep polling: webhooks need a published app and public TLS. Treat error 10 as "not enough viewers". Low impressions mean a small call budget. `replies` can read 0 by region |
| IG4 | Show only the metrics the route provides |
| IG5 | Review the `instagram_*` permissions for Facebook Login or Unified. Resolve the messaging permission before choosing Unified. Add privacy policy, terms URL, Business Verification |

**Can be built before the live checks** (mocked): the additive tables, token encryption with round-trip tests,
OAuth `state` handling, disconnect-deletes-everything, the due-item poller and call budget, tenant isolation tests,
and the UI against fixture data. **Wait for the checks before fixing:** the login URL and token exchange, the
refresh job, the final metric columns, story discovery, and any webhook work.

## Not verified

- Anything against the live API, including whether numbers match the app.
- Which setup tabs a new app really gets.
- Story listing with Unified or Instagram Login tokens.
- Whether `instagram_manage_messages` can be removed from a Unified configuration.
- `localhost` redirect acceptance, and whether a Unified token can be generated with no redirect URL saved.
- Whether Unified and Facebook Login setups can share one app.
- Graph API v27.0 release and retirement dates.

## Sources

All are official Meta pages, read on 2026-12-28. No third-party sources. Most were read as Meta's own Markdown
(`.md`) text; [RATE] as HTML; [LEVELS] and [BLOG2018] through a summarising fetch tool.

- [OVR] <https://developers.facebook.com/documentation/instagram-platform/overview>
- [CREATE] <https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app>
- [INS] <https://developers.facebook.com/documentation/instagram-platform/insights>
- [MI] <https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights>
- [AI] <https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights>
- [MEDIA] <https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media>
- [IGUSER] <https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user>
- [MEDIA-EDGE] <https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media>
- [STORIES] <https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/stories>
- [F-START] <https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/get-started>
- [U-START] <https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started>
- [U-AUTH] <https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication>
- [U-PERM] <https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions>
- [MIG] <https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide>
- [I-START] <https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started>
- [I-LOGIN] <https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login>
- [I-REFRESH] <https://developers.facebook.com/documentation/instagram-platform/reference/refresh_access_token>
- [WHF] <https://developers.facebook.com/documentation/instagram-platform/webhooks/fields>
- [WHSETUP] <https://developers.facebook.com/documentation/instagram-platform/webhooks/setup>
- [REVIEW] <https://developers.facebook.com/documentation/instagram-platform/app-review>
- [UC] <https://developers.facebook.com/documentation/development/create-an-app/instagram-use-case>
- [APP] <https://developers.facebook.com/documentation/development/create-an-app>
- [REG] <https://developers.facebook.com/documentation/development/register>
- [MODES] <https://developers.facebook.com/documentation/development/build-and-test/app-modes>
- [BIZVER] <https://developers.facebook.com/documentation/development/release/business-verification>
- [ACCVER] <https://developers.facebook.com/documentation/development/release/access-verification>
- [BASIC] <https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/basic-settings>
- [DDEL] <https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback>
- [FLFB] <https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business>
- [FBLONG] <https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived>
- [FBSEC] <https://developers.facebook.com/documentation/facebook-login/security>
- [MANUAL] <https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow>
- [RATE] <https://developers.facebook.com/docs/graph-api/overview/rate-limiting/>
- [LEVELS] <https://developers.facebook.com/docs/graph-api/overview/access-levels>
- [BLOG2018] <https://developers.facebook.com/blog/post/2018/06/08/enforce-https-facebook-login/>

[OVR]: https://developers.facebook.com/documentation/instagram-platform/overview
[CREATE]: https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app
[INS]: https://developers.facebook.com/documentation/instagram-platform/insights
[MI]: https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights
[AI]: https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights
[MEDIA]: https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media
[IGUSER]: https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user
[MEDIA-EDGE]: https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media
[STORIES]: https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/stories
[F-START]: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/get-started
[U-START]: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started
[U-AUTH]: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication
[U-PERM]: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions
[MIG]: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/migration-guide
[I-START]: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started
[I-LOGIN]: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login
[I-REFRESH]: https://developers.facebook.com/documentation/instagram-platform/reference/refresh_access_token
[WHF]: https://developers.facebook.com/documentation/instagram-platform/webhooks/fields
[WHSETUP]: https://developers.facebook.com/documentation/instagram-platform/webhooks/setup
[REVIEW]: https://developers.facebook.com/documentation/instagram-platform/app-review
[UC]: https://developers.facebook.com/documentation/development/create-an-app/instagram-use-case
[APP]: https://developers.facebook.com/documentation/development/create-an-app
[REG]: https://developers.facebook.com/documentation/development/register
[MODES]: https://developers.facebook.com/documentation/development/build-and-test/app-modes
[BIZVER]: https://developers.facebook.com/documentation/development/release/business-verification
[ACCVER]: https://developers.facebook.com/documentation/development/release/access-verification
[BASIC]: https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/basic-settings
[DDEL]: https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback
[FLFB]: https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business
[FBLONG]: https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived
[FBSEC]: https://developers.facebook.com/documentation/facebook-login/security
[MANUAL]: https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow
[RATE]: https://developers.facebook.com/docs/graph-api/overview/rate-limiting/
[LEVELS]: https://developers.facebook.com/docs/graph-api/overview/access-levels
[BLOG2018]: https://developers.facebook.com/blog/post/2018/06/08/enforce-https-facebook-login/
