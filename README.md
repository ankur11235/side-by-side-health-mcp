# Side-by-Side Health MCP

**Ask Claude how your Fitbit and your Apple Watch compare, with every number labelled by the device that measured it.**

This is a small, read-only connector for people who wear (or have worn) both a Fitbit and an Apple Watch and use an iPhone. A connector is a small program that lets Claude look something up for you. This one looks up your own health readings in your own Google account. (The technical name for the connector standard is [MCP](https://modelcontextprotocol.io).)

**You run your own copy.** There is no shared service to sign in to. You put a copy on your own free Cloudflare account and connect it to your own Google account. Nobody else's copy can see your data, and yours cannot see theirs.

Unofficial. Not affiliated with Google, Fitbit, Apple, Cloudflare or Anthropic. Wellness information only, not medical advice.

## What it does

- **Side by side, never blended.** Each answer puts the Fitbit reading next to the Apple Health reading and shows the gap. Nothing is merged or averaged across devices.
- **Honest about gaps.** A device with no data shows as *missing*, not zero. Recent days carry a note that Apple Watch data can arrive late. If a limit cuts a day short, the answer names that day.
- **Heart rate variability kept apart.** Fitbit and Apple Watch measure it in different ways (called RMSSD and SDNN). They are returned in separate lists and never compared.
- **One page for a doctor's visit.** Sleep, resting heart rate and steps over the last 30 to 90 days: up to three main points, blank lines to fill in by hand, and usual levels per source. It states what the devices recorded and gives no cause, diagnosis or advice.
- **Read-only.** It asks Google only for permission to read, and has no way to change or delete anything.
- **Locked to one Google account.** Anyone else who finds your connector's address is turned away, and the permission they just gave is cancelled on the spot.

Things you can ask Claude once it is set up:

- "Compare my steps from Fitbit and Apple Watch for the last week."
- "Do my two watches agree on my resting heart rate?"
- "Show my heart rate hour by hour yesterday from both devices."
- "How did each device score last night's sleep?"
- "Is my Apple Watch data up to date?"
- "Make a one-page health summary for my doctor's appointment."

| Question type (tool) | What comes back |
|---|---|
| `sources_status` | Which devices and apps sent each kind of data recently, and how old the newest reading from each is |
| `compare_daily` | Steps, distance, active energy and resting heart rate per day, one column per source, with the gap (up to 7 days) |
| `compare_heart_rate` | One day of heart rate, hour by hour, one column per source |
| `hrv` | Heart rate variability in separate lists by measuring method (up to 31 days) |
| `sleep` | Sleep sessions per source, by the morning you woke up, with bed and wake times (up to 14 days) |
| `workouts` | Workout sessions with the source of each (up to 31 days) |
| `doctor_visit_page` | One page for a doctor's visit: sleep, resting heart rate and steps over 30 to 90 days, ending yesterday or earlier. Each row is one source. Steps are Google's own daily totals for Fitbit and Google watches only; Apple Health steps are left out |

## How it works

```
Apple Watch ──> Apple Health ──┐
                               ├─> Google Health app (on your iPhone) ──> Google's cloud
Fitbit ────────────────────────┘                                              │
                                                                  Google Health API (read-only)
                                                                              │
Claude  <──────────────  this connector (your own Cloudflare Worker)  <───────┘
```

1. Google's own iPhone app (Google Health, formerly the Fitbit app) can upload your Apple Health data to Google, where it sits next to your Fitbit data. You install nothing of ours on your phone.
2. Google marks each reading with where it came from (for example `FITBIT` or `HEALTH_KIT`, Apple's name for Apple Health).
3. When you ask Claude a question, Claude asks your connector. Your connector asks Google for the raw readings, groups them by that mark, and hands Claude a table.

The connector lives on Cloudflare Workers, a service that runs small programs at a web address. It needs a public address because Claude on your phone cannot reach a program on your laptop.

## What it stores

**Nothing about your health, anywhere.**

- **No health data is kept.** There is no database, no file storage and no saved cache. The connector fetches from Google, reshapes, answers and forgets. Logging is switched off.
- **Four settings are kept, in Cloudflare's secret store for your account only:** your Google client ID, your Google client secret, the one email address that is allowed in, and an encryption key (`SEAL_KEY`) that the setup script creates and never shows to anyone, including you.
- **Your Google permission is not stored on the server either.** It is encrypted with `SEAL_KEY` and carried inside the token that Claude holds. Without `SEAL_KEY` it cannot be read. See [docs/DESIGN.md](docs/DESIGN.md).
- **Nothing secret is in this repository.** `.gitignore` blocks the usual files that could hold secrets or health exports.

**Who still sees your data:** Google (it holds it), Cloudflare (it passes through their computers, encrypted in transit), and Anthropic (Claude reads the answers in order to reply to you). That is true of any connector like this one.

**To cut off access at any time**, do any one of these: remove the connector in Claude; remove the app at <https://myaccount.google.com/connections>; or run `npm run setup`, choose REPLACE and ask for a new encryption key, which makes every token ever issued worthless.

## Limits

Being straight about them:

1. **Tried on one real account so far.** The author uses it with a Fitbit and an Apple Watch. Other device combinations are covered only by automated tests that use made-up data shaped like Google's documentation. Real data from other devices may hold surprises.
2. **You must connect again every 7 days by default.** This is Google's rule for apps in "Testing" mode. See [Google's 7-day limit](#googles-7-day-limit).
3. **Short ranges.** Reading raw readings is heavier than reading Google's ready-made totals, so step comparisons cover at most 7 days per question.
4. **Late data.** Apple Watch readings reach Google only when the Google Health iPhone app uploads them, which can be hours later.
5. **How Apple readings are labelled depends on Google.** If Google passes the device name, you see "Apple Health · Apple Watch" and "Apple Health · iPhone" as separate columns. If it passes one name for both (on the author's account, "Apple Health · com.apple.health"), phone and watch readings arrive mixed, and plain adding counts the same steps twice. The connector cannot split them. Where readings under one name overlap in time, it counts that time once, using the higher reading, for steps, distance and active energy. Such a day is marked as an estimate, with the plain sum beside it as `raw_sum`, and a warning names the day. The estimate can be a little low if phone and watch each counted different steps in the same minute.
6. **Google's replies can be cut short.** Google has returned at most about 5,000 readings for one question without saying that more exist. The connector asks one day at a time to stay under that, and names any day that may still be incomplete. A very busy day of heart rate is read again in four parts. HRV, sleep and workout questions do not yet have that day-by-day protection.
7. **Trade-offs of having no database** (explained in [docs/DESIGN.md](docs/DESIGN.md)): a sign-in code could be reused within its 2-minute life by someone who also holds the matching secret, and a single token cannot be cancelled on its own; you cancel all of them by making a new encryption key.

## Set it up

About 30 to 45 minutes. Everything used here is free.

**You need:**

- a Fitbit and an Apple Watch, and an iPhone on iOS 16.4 or later with the Google Health app;
- an adult Google Account (Google's rule for linking Apple Health);
- a free [Cloudflare account](https://dash.cloudflare.com/sign-up);
- a computer with [Node.js](https://nodejs.org) version 22.19 or newer (a free program that runs the setup commands; the version marked "LTS" on its site is fine);
- a Claude account. Custom connectors work on every plan, but the Free plan allows only one, and on a Team or Enterprise plan only an owner (or someone they have given that right) can add one.

**What a "terminal" is:** a window where you type commands. On a Mac, open the app called Terminal. On Windows, open Command Prompt (not PowerShell, which often blocks these commands). Each grey box below is one command: paste it, press Enter, and wait for it to finish before the next.

### Step 1: On your iPhone

1. Install the **Google Health** app (the app that used to be called Fitbit) and sign in with your Google account. Pair your Fitbit there if you have not already.
2. In the app: tap **Connections** (top left) → **Apps and services** → under "Add connections", **Apple Health** → **Get started** → **Agree**. Then allow the data types you want to compare, or tap **Turn All Categories On**, and tap **Done**.
3. Pull down on the **Today** tab to force a first upload.

### Step 2: Get your copy of this project

Go to <https://github.com/ankur11235/side-by-side-health-mcp>, click the green **Code** button → **Download ZIP**, and unzip it.

If you use git, clone it instead:

```bash
git clone https://github.com/ankur11235/side-by-side-health-mcp.git
```

Open a terminal **in that folder**. On a Mac: right-click the folder in Finder → **New Terminal at Folder**. On Windows: open the folder, click the address bar, type `cmd` and press Enter. The right folder is the one that contains `package.json`; unzipping sometimes puts it inside another folder of the same name.

Check that Node.js is installed. This should print `v22.19.0` or higher. If it prints a lower number, or an error, install the current version from [nodejs.org](https://nodejs.org) and open a new terminal:

```bash
node --version
```

### Step 3: Put your copy online (Cloudflare)

Sign in to Cloudflare from the terminal. A browser window opens; click **Allow**.

```bash
npx wrangler login
```

(The first time, it asks whether to install "wrangler", Cloudflare's own tool. Answer `y`.)

Optional, but best done now: open the file `wrangler.jsonc` in a text editor and change `TIMEZONE` from `UTC` to your own, for example `Europe/London` or `America/New_York`, so that "today" means your today.

Put the connector online:

```bash
npx wrangler deploy
```

On a new Cloudflare account it may first ask "Would you like to register a workers.dev subdomain now?". Answer `y`, type a short name of your own (small letters, numbers and dashes) and confirm. That name becomes the `YOUR-NAME` part of your address, so choose one you do not mind being public. A brand-new address can take a few minutes to start working.

It prints your connector's address, which looks like this:

```
https://side-by-side-health-mcp.YOUR-NAME.workers.dev
```

**Keep that terminal window open.** You need the address in the next two steps. Opening the address in a browser now shows "Setup is not finished". That is expected.

> **Copy the address from the terminal, not from an email or chat message.** If you send the address to yourself, many email and chat apps quietly replace it with their own redirect link (a long address that starts with something like `safelinks.protection.outlook.com`, `urldefense.com` or `google.com/url`). It looks clickable, but it is not your connector's address, and Google and Claude will both reject it. The setup script in Step 5 refuses such links and prints the right addresses for you to copy.

### Step 4: Let it read from Google (Google Cloud)

You are creating your own private "app" in Google's developer console that only you use.

1. Create a project: <https://console.cloud.google.com/projectcreate>
2. Turn on the Google Health API: <https://console.cloud.google.com/apis/library/health.googleapis.com> → **Enable**
3. Consent screen: <https://console.cloud.google.com/auth/overview> → **Get started**. Enter any app name and your own email, choose audience **External**, enter your email again as the contact, read and accept Google's user data policy, and click **Create**. Then open **Audience**, and under **Test users** click **Add users**, enter your own Google address and click **Save**. Without this step Google refuses your sign-in.
4. Under **Data access**, click **Add or remove scopes**, search for "Google Health API" and tick these three permissions ("scopes"). Then click **Update**, and **Save** on the page behind it. All three are read-only:
   - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
   - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
   - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
5. Under **Clients → Create client**: choose type **Web application**. Under **Authorized redirect URIs**, add your address from Step 3 followed by `/callback`:

   ```
   https://side-by-side-health-mcp.YOUR-NAME.workers.dev/callback
   ```

6. Google now shows a **client ID** and a **client secret**. **Google shows the full secret only this once**, so leave that box open until you finish Step 5. If you close it too soon, open the client again and add a new secret. New settings can take from 5 minutes to a few hours to start working at Google.

### Step 5: Give the connector its settings

In the terminal, in the project folder:

```bash
npm run setup
```

The script asks you four things in plain words, one at a time, and checks each answer before moving on:

| It asks for | Where you get it | Shown as you type? |
|---|---|---|
| Your connector's address | The terminal, from Step 3 | Yes |
| Google client ID | The Google page from Step 4 (use its copy button) | Yes |
| Google client secret | The same Google page (use its copy button) | **No, it stays hidden.** Paste and press Enter |
| Your Google email address | You type it. It is the one account that will be let in | Yes |

You never type a setting name. If you paste a value into the wrong question (for example the secret where the client ID goes), the script says so and asks again. It creates the encryption key itself, sends all four settings to your Cloudflare account, and finishes by checking that the connector is running:

```
✓ The connector is running.
```

It then prints the two addresses you need (one for Google, one for Claude), ready to copy.

To check on the connector at any later time without changing anything:

```bash
npm run setup -- --check
```

<details>
<summary>Doing this step by hand instead</summary>

You can use Cloudflare's own command four times. The word after `put` is the setting's **name** and must be typed exactly as shown. The command then asks for the **value**. Pasting a value where the name goes creates a wrongly named setting, and the connector will keep saying "Setup is not finished".

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
```

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

```bash
npx wrangler secret put ALLOWED_EMAIL
```

```bash
openssl rand -base64 48 | npx wrangler secret put SEAL_KEY
```

</details>

### Step 6: Add it to Claude

1. Open [claude.ai/customize/connectors](https://claude.ai/customize/connectors) → **Add** → **Add custom connector**.
2. Paste your address followed by `/mcp`, copied from what the setup script printed:

   ```
   https://side-by-side-health-mcp.YOUR-NAME.workers.dev/mcp
   ```

3. Click **Continue** if it is shown, leave the sign-in settings as Claude fills them in, and click **Add**. If Claude does not start the sign-in by itself, click **Connect**. You see this connector's own page first, then Google's. Google warns that the app is unverified: that is because it is your own private app. Continue, and leave the health boxes ticked.
4. The connector now also appears in Claude on your iPhone. Ask: *"Check my health sources status."*

### If something goes wrong

| What you see | What it means |
|---|---|
| "Setup is not finished. Missing or too short: ..." | The named settings are not on the connector yet. Run `npm run setup`. |
| Claude: "Could not find an MCP server at this URL" | The address is not exactly your connector's address plus `/mcp`. Copy it again from the setup script's output. A redirect link from an email app causes this. |
| Google: `redirect_uri_mismatch` | The address in Google Cloud under **Authorized redirect URIs** is not exactly your address plus `/callback`. |
| Google: `invalid_client` | The client ID or secret was pasted wrongly. Run `npm run setup`, choose REPLACE, and paste them afresh. |
| "This account is not allowed" | You signed in with a different Google account from the email you gave the setup script. |
| Claude asks you to connect again after a week | That is [Google's 7-day limit](#googles-7-day-limit). |
| Apple Watch columns are empty | Open the Google Health app on your iPhone and pull down on the Today tab to upload. |

## Google's 7-day limit

In Step 4 your Google "app" starts in **Testing** mode. What Google's own documentation says about that, checked on 24 December 2026:

- **In Testing mode, permission ends after 7 days.** Google: "Authorizations by a test user will expire seven days from the time of consent", and the long-lived token goes with it ([Manage App Audience](https://support.google.com/cloud/answer/15549945)). Google's Health API page says the same ([Health API setup](https://developers.google.com/health/setup), "Token behavior during testing"). So every 7 days Claude asks you to connect again. Nothing is lost; you click Connect and sign in.
- **In "In production" mode, Google's Health API page says tokens "generally don't expire unless they are revoked or remain unused for a prolonged period (typically six months)"**, and it advises publishing the app to avoid the 7-day expiry.
- **An app in production that has not been through Google's verification** shows an "unverified app" warning at sign-in and is limited to 100 new users, according to the audience page. Google's Health page says that supporting more than 100 users needs a third-party security review.

**What the documentation does not say:** none of these pages states outright that an *unverified* app switched to "In production" gets the longer-lived tokens for the Health permissions. The Health page's sentence is not tied to verification either way. We have not tested it. If you want to try, the switch is on the **Audience** page of the Google console (**Publish app**).

Google's audience page also describes a **Personal** mode for apps used only by the account that created them, which it says is "not subject to the OAuth user cap or 7-day test user token expiration". It is "a one-time selection when configuring a new application": an existing External app, like the one made in Step 4, cannot be switched to it. Google's Health pages do not mention it, and we have not tested it with the Health API.

## How this differs from other projects

This was built after looking at what already exists. Plenty does: a GitHub repository search for "google health mcp" returned 200 results on 24 December 2026 (not all of them are Google Health connectors). Several projects do far more than this one. Use them if they fit you better.

The notes below are taken from each project's own README, checked on 24 December 2026. Projects change, so check their pages for the current picture.

| Project | What it offers | How it differs from this one |
|---|---|---|
| [Open Health Sync](https://github.com/soma-intelligence/open-health-sync) | A self-hosted health data platform with 19 sources, several export formats and a read-only MCP server | A bigger system: a Go program plus a Postgres database (its quickstart uses Docker). Apple Health data comes from an iOS app using its Swift SDK, or from an export file |
| [Quantified Self MCP](https://github.com/Thecimal/quantified-self-mcp) | Local-first analysis with built-in caveats about how strong the evidence is | Keeps your data in a local database (SQLite) on your computer. Fitbit data comes in through a Google Takeout export file |
| [stasnowaczyk/google-health-mcp](https://github.com/stasnowaczyk/google-health-mcp) | 20 tools returning compact summaries, one-click deploy to Cloudflare, or a Claude Desktop install | Built around summaries rather than a device-by-device comparison. Keeps the encrypted sign-in grant in Cloudflare's key-value store |
| [limbowalker/google-health-mcp](https://github.com/limbowalker/google-health-mcp) | Multi-user; shows which source each entry came from; coaching goals; can log meals, water, weight and workouts if you grant write access | Reads Google's merged ("reconciled") stream by default. Uses a Firestore database on Firebase. Can write as well as read |
| [rickygarim/fitbit-google-health-mcp](https://github.com/rickygarim/fitbit-google-health-mcp) | Read-only, no database, can filter by source (Fitbit or Apple Health), reports conflicts between sources | Runs as a local program on your computer. By default, when two sources disagree at the same moment it keeps one by a priority order (Fitbit first) |

What this project concentrates on: **the comparison itself is the product.** Two devices, two columns, the gap between them, and guard rails (missing is not zero, late data is flagged, HRV methods are never mixed), in a form small enough to read in one sitting. Going by the five READMEs above, none of those projects makes that side-by-side table its main output.

## Develop

```bash
npm test
```

No install step: the connector has no dependencies. The tests use made-up data, a pretend Google and a pretend Cloudflare; they never touch the network.

```bash
node evals/run.mjs .
```

This scores the finished answers on 24 made-up situations with the right answers worked out by hand. See [evals/README.md](evals/README.md).

```
src/index.js       front door: routes each request
src/oauth.js       sign-in (Claude to this server, this server to Google)
src/seal.js        encrypted envelopes that replace a database
src/google.js      every call to Google, all read-only
src/mcp.js         the MCP conversation with Claude
src/tools.js       the seven questions Claude can ask
src/compare.js     the side-by-side logic (pure functions)
src/summary.js     the doctor-visit page (pure functions)
scripts/setup.mjs  the setup script from Step 5
```

To understand why it is built this way, read [docs/DESIGN.md](docs/DESIGN.md).

## License

[MIT](LICENSE). You may use, copy and change it freely; it comes with no warranty.
