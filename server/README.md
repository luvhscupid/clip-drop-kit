# clip-drop owner server

Knows one iPhone by its passkey and two browsers on the PC that the iPhone let in, and hands the clip-drop page a Google pass that lasts an hour.
Clips never go through it.
Runs as one Vercel function on the free plan. `setup/setup.mjs vercel` gives it its settings.

## What it holds
One sealed file in a private Vercel Blob: the iPhone's public passkey, the names and key fingerprints of the browsers on the PC and Google's lasting access. The key to it comes from the
Google client secret, which stands only in Vercel's settings as `GOOGLE_CLIENT_SECRET`. The setup script puts it there without showing it.

## What that access reaches
Files made by clip-drop's own Google project (the OBS uploader and the page), and uploading to YouTube. Not the rest of the Drive,
no YouTube videos can be read, changed or deleted with it, no mail.

## Rules it keeps
- Answers only the page in `PAGE_ORIGIN`. Anything else published under that address counts as the same site.
- Three places: one iPhone (passkey, Face ID each time) and two browsers on the PC (remembered, no prompt). A third browser is refused until the owner takes one out on the iPhone.
- Setting up: a Google sign-in by the account that owns the clips folder, on the PC. It gives a code for the iPhone, good once, ten minutes. The iPhone's passkey lets both in.
- Another browser later: it shows a code, the iPhone approves it with Face ID. Both screens show the same number.
- Letting a browser in, taking it out and cutting off: only the iPhone, with a Face ID from the last five minutes.
- Challenges: five minutes, once. Sessions: one hour.
- Each browser makes its own key, and scripts can't read it. Every sign-in also hands out a new step, so a copy of the browser's data is refused once the browser has moved on, and the browser is refused if the copy went first.
- 60 requests a minute from one address, for each running copy. Strangers can't use up the store's monthly allowance quickly.

## Can't be prevented
- Whoever uses one of those browsers on the PC gets in. So does a copy of the browser's data that is used before the PC signs in again.
- The iPhone passkey lives in iCloud Keychain, so other devices on the same Apple account with it switched on can use it too.
- A Google pass already handed to a device works until its hour is over, even after the device is removed (cut-off ends it).
- Whoever controls the owner's Google or Vercel account, or can push to the page's repository, can get in.

## Cutting it all off
The page's cut-off button, or remove clip-drop at myaccount.google.com/connections, or delete the Vercel project.

## Tests
`npm ci && npm i --no-save jsdom && npm test`
