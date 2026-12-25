# Why it is built this way

Plain-words notes on the main choices, for anyone learning from this code.

## 1. Borrow Google's phone app instead of writing our own

Apple Watch data lives in Apple Health, on the iPhone. Apple offers no website to fetch it from: only an app on the phone can read it. The usual answer is to write an iPhone app, which means an Apple developer account, a yearly fee and a second codebase.

Google's own Health app already does that job. It can upload Apple Health data to Google's cloud, where the Fitbit data already is, and Google's API then returns both, each reading marked `HEALTH_KIT` or `FITBIT`. So we write zero phone code.

**The price:** we depend on Google's upload. It can run hours late, and we only see what Google chooses to pass on.

## 2. Read raw readings, not Google's tidy totals

Google offers two views. The "reconciled" view merges all devices into one clean stream. Convenient, but the merge erases exactly what we care about: which device said what. The "raw" view returns every reading with its source attached.

We use only the raw view and do the daily totals ourselves, per source.

**The price:** more data to fetch (a day of steps can be 1,440 readings per device), so comparisons are limited to a week at a time. Google has also been seen to stop a single answer at about 5,000 readings without saying more exist, so steps, distance and energy are fetched one day at a time, and any day that may still be incomplete is named in the answer.

## 3. No database: sealed envelopes instead

A sign-in server normally has to remember things: which apps registered, which sign-ins are half finished, which tokens it issued, and the Google permission for each user. That means a database, and a database of tokens is a thing that can leak.

Here, anything the server needs to remember is written on a slip, locked in an envelope only the server can open (encryption with `SEAL_KEY`), and **given to the other party to hold**. When they hand it back, the server opens it and reads its own note. This works for:

- the app's ID (the envelope contains its allowed return addresses),
- the half-finished sign-in (carried through Google's `state` field),
- the one-time code,
- the tokens Claude holds, which contain your Google permission, encrypted.

The encryption (AES-GCM) both hides the contents and detects tampering. Each envelope also has a "kind" baked in, so a one-time code can never be passed off as an access token.

**The price, honestly:**

- The server cannot cross a code off a list after use, because there is no list. A code lives 2 minutes and is useless without a second secret (PKCE) that only the real Claude has.
- The server cannot cancel one token by itself. You cancel all of them by changing `SEAL_KEY`, or by removing the app in your Google account.
- If `SEAL_KEY` leaked *and* someone captured a token, they could read your Google permission. So `SEAL_KEY` is created by the setup script, which never shows it to anyone.

For one person's connector, we think that trade is worth it. For a service with many users, it would not be.

## 4. Locked to one Google account

A public web address will be found by strangers. Three checks keep them out:

1. After Google sign-in, the server asks Google "which account is this?" If it is not `ALLOWED_EMAIL`, it stops and tells Google to revoke what was just granted.
2. The email is checked again on every single data request, so changing `ALLOWED_EMAIL` shuts out old tokens immediately.
3. A cookie ties each sign-in to the browser that started it, so nobody can prepare a sign-in link and trick you into completing it for them. The page that starts sign-in also names the app and where you will be sent back to.

## 5. HRV in separate lists

Heart rate variability is not one measurement. Fitbit reports **RMSSD**, taken through the night. Apple Watch reports **SDNN**, from short checks during the day. Different formula, different time of day. A "40" from one is not a "40" from the other.

So the code sorts readings by *which formula produced them*, returns separate lists, and offers no "difference" between them. There is a test that fails if anyone adds one.

Two details learned from real data. Google's daily HRV summary is documented as RMSSD, but for Apple Health it arrived holding Apple's SDNN numbers, so summaries from an SDNN-only source go in an SDNN list. And an unset number can arrive as 0, so 0 is treated as "not measured": Google documents RMSSD as lying between 1 and 200.

## 6. Missing is not zero, and late is not low

If the Apple Watch column is empty for Tuesday, that might mean the watch was in a drawer, or that the upload has not happened yet. Neither is "0 steps". The table returns `null` with a note, and does not compute a gap for that day. Days from yesterday onward carry a note that data may still be arriving, and `sources_status` shows how old each device's newest reading is.

## 7. No libraries

There are official toolkits for MCP and for sign-in. This project uses none: the MCP conversation is about 80 lines in `src/mcp.js`, and sign-in is one file.

Two reasons. First, learning: you can read every line that runs. Second, trust: for code that touches health data, "about 1,300 lines, no dependencies" is something a stranger can actually audit, and there is no supply of third-party updates to worry about.

**The price:** we support the parts of MCP we need (tools) and nothing more, and we must keep up with protocol changes ourselves.

## 8. Cloudflare Workers

Claude on a phone can only use a connector that lives at a public web address; a program on your laptop is not reachable. Workers is free at this scale, needs no server upkeep, and runs standard web JavaScript, which is why the same code also runs in Node for the tests.

## 9. A setup script instead of four commands

Cloudflare's command for saving a secret takes the setting's name first and its value second. Done by hand four times, it is easy to paste a value where a name goes, and the only symptom is a connector that keeps saying "Setup is not finished".

`scripts/setup.mjs` asks for values only, by plain names, checks that each one has the right shape for its question, hides the client secret as it is pasted, creates `SEAL_KEY` itself, passes every value to Cloudflare's tool on a private pipe (never as part of a command or a file), and ends by fetching the connector's front page to confirm it runs. It also refuses addresses that an email app has wrapped in a redirect link.

## What the tests prove, and what they do not

`npm test` runs 103 checks: envelopes cannot be forged or reused as another kind; the wrong Google account is refused and revoked; a stolen code fails without its secret; sources are never added together; missing is never zero; HRV methods stay apart; long ranges come back complete or name the days that are not; overlapping readings under one source name are counted once; the doctor-visit page reports without judging and leaves the lines for you blank; the six comparison questions send only GET requests to the health API (the doctor-visit page also sends one POST, to ask Google for daily step totals; it runs on the same read-only permission); and the setup script saves each value under the right name without showing a secret.

They do **not** prove that real Google data always looks the way Google's documentation says. The connector has been used with one real account; three differences from the documentation found there are now covered by tests.
