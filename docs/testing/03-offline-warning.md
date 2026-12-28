# Testing: offline warning (Nice to Have #1)

Stacked on the Planner PR (`phase/c1-p1-planner`): merge that one first. No database change.

## Setup
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/offline-warning
```
```bash
npm run dev
```
Open http://localhost:8787.

## Online (nothing should change)
- [ ] Videos, a video's page and Planner show **no** warning.
- [ ] Click **Sync**. It works as before.

## Without cutting Wi-Fi: block only the server's internet
This runs the app so that it can be reached on your Mac but cannot call out over HTTPS. Stop `npm run dev`
(Ctrl+C) and start it like this:
```bash
sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote tcp "*:443"))' npm run dev
```
Your browser still thinks it is online, which is the "Wi-Fi with no internet" case. The terminal will print
red `Upstream unreachable` lines: that is expected.

- [ ] Reload http://localhost:8787. Within a second or two a pill at the bottom says
      "It looks like you aren't connected to the internet".
- [ ] Open a video, then **Planner**. The pill is on both.
- [ ] On the Videos page click **Sync**. It says "Sync failed: It looks like you aren't connected to the
      internet. Check your connection and try again." and no longer "internal error; reference = ...".
- [ ] Planner still works (create a plan, then delete it). Your data is local, so only Sync needs the internet.
- [ ] Narrow the window to phone width (about 375px). The pill fits and nothing scrolls sideways.
- [ ] Leave the page open, press Ctrl+C and run plain `npm run dev`. The pill disappears by itself within
      about 15 seconds of the server being back.

## Without cutting Wi-Fi: the browser's offline switch
- [ ] With `npm run dev` running and a page open, open DevTools, go to **Network** and change "No throttling"
      to **Offline**. The pill appears immediately.
- [ ] Click **Sync**. It says "Sync failed: Couldn't reach Ariadne. Check your connection and try again."
      (this switch also cuts the browser off from the local server).
- [ ] Switch back to "No throttling". The pill disappears.

## With Wi-Fi really off
- [ ] With the app open, turn Wi-Fi off. The pill appears almost immediately.
- [ ] Click **Sync**. You get the plain "aren't connected to the internet" message.
- [ ] Reload the page while still off. The pill is there as soon as the page loads.
- [ ] Turn Wi-Fi back on. The pill clears within about 10 seconds.

## Dev server stopped
- [ ] Press Ctrl+C on `npm run dev` and click **Sync** on the open page. You get "Couldn't reach Ariadne",
      and **no** internet pill, because on localhost this is not an internet problem.

## Not verified by the agent
- Actually switching Wi-Fi off (only the two simulations above, with the browser switch imitated in code).
- A network that accepts connections but never answers, or a hotel/airport login page. The warning should
  appear after 5 seconds in the first case; Sync itself could hang. A login page may not be detected.
- A real phone, a screen reader, and a deployed (non-localhost) copy.

## Choices to confirm
- The pill sits at the bottom centre, so it never covers the navigation. It has no close button.
- The server is asked on page load, when you return to the tab, when Sync is clicked, every 60 seconds while
  online and every 10 while offline. The check is an empty request to `www.googleapis.com` with no API key,
  so it uses no YouTube quota.
- Sync is not disabled while the pill shows, in case the check is wrong.
