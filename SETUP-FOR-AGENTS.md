# Set up clip-drop for the person you work for

You are an AI agent on this person's own computer. This file takes you from nothing to their own clip page: hosted on their GitHub, clips in their Google Drive and YouTube, and a sign-in with a passkey on their iPhone. You do all the work. They only sign in, fill in one Google form, and make the passkey.

## Rules

1. **Everything belongs to this person.** Use only accounts they sign in to during this setup. Never reuse an address, key or id you find in this repository, in its history, or on another clip-drop page. The scripts refuse them too.
2. **Secrets never pass through you.** Don't open, print, copy or ask for `client_secret*.json`, `client.json`, `token.json`, a password, or a sign-in code from a mail or text. The scripts move the secret for you. A one-time code that *your command* prints is fine to show: the person types it in at GitHub or Vercel.
3. **These clicks are the person's, not yours,** even if you can control their browser: signing in, making an account, accepting terms, the permission screens, Google's "Publish app", the passkey.
4. **Three sittings, not ten.** Do everything you can before each of the three blocks marked **PERSON**, then give that whole block as one message. If they get stuck, send the whole part again with its address, not only the missing word.
5. **Believe the check, not the command.** Each step ends in a check. Don't go on past one that fails. After two failed tries, stop and tell them what you saw.
6. Before you run anything, read the code that touches their secret: `setup/setup.mjs`, `uploader/google.mjs`, `uploader/upload.mjs`, and `server/lib/`. If it does something this file doesn't say, stop and tell them.
7. Never push with `--force`, and never delete a project, repository or folder that was there before you.

Run commands from the repository's folder unless a step says otherwise, one at a time. Words in CAPITALS are yours to fill in. Commands that wait for the person can take minutes: run those in the background or with a long time limit, and read what they print.

## What they need

Tell them this first, and ask the questions, in one message:

> I'll set up your own clip page. You sign in three times, fill in one Google form, and use Face ID once. The free plans of GitHub, Google and Vercel are enough. Vercel's is for personal use, not for a business.
> **I'll make, in your name:** a public GitHub repository, a Google Cloud project, a public Google Drive folder, and a Vercel project with a small private store. Vercel will hold the key that lets your page add clips to your Drive and YouTube.
> **Good to know:** your page, its code on GitHub, and every clip on it are public to anyone with the link, including voices in the clips.
> **You need:** a Google account with a YouTube channel, a GitHub account, a Vercel account (you can sign up with GitHub), and an iPhone with iCloud Keychain on.
> 1. What first name should the page show, as in "Sam's clips"?
> 2. Do you have all of those?
> 3. (Only on Windows) Should OBS ever post clips by itself while you play? Most people say no.
> 4. Is it OK that I make those things in your name, public where I said so?

- **No clear yes to question 4?** Don't start.
- **The page is for a business?** Then Vercel's free plan isn't for them. Leave out part 5, or they choose a paid plan themselves.
- **No iPhone?** Leave out part 5. The page then signs them in with Google's own window, about once an hour. An Android phone hasn't been tried.
- **You run in the cloud, not on their computer?** Stop. The Google sign-in in part 4 has to come back to a browser on the same computer.
- **Windows, macOS or Linux** all do for the page. The OBS script at the end is for Windows only.

## 1. Tools (you)

Check each, and install what's missing with the person's OK:

| Tool | Check | Windows | macOS |
|---|---|---|---|
| Node.js 20 or newer | `node -v` | `winget install OpenJS.NodeJS.LTS` | `brew install node` |
| Git | `git --version` | `winget install Git.Git` | `brew install git` |
| GitHub CLI | `gh --version` | `winget install GitHub.cli` | `brew install gh` |
| Google Cloud CLI | `gcloud --version` | `winget install Google.CloudSDK` | `brew install --cask gcloud-cli` |

On Linux use the distribution's own packages, or each maker's install page.

Open a new terminal after installing. Vercel's tool needs no install: `npx --yes vercel@69`, the version this file was written for.

If you don't have the project yet: `git clone --depth 1 https://github.com/luvhscupid/clip-drop-kit clip-drop`, and go into the folder.

## 2. PERSON, first time: three sign-ins

Start each command yourself, in the background with its output in a file if your terminal can't wait, and leave it running. It opens a browser or prints an address with a code. Skip one that is signed in already, but show them the account and ask if it's the right one.

| Command | Signed in? |
|---|---|
| `gh auth login --hostname github.com --git-protocol https --web` | `gh api user --jq .login` |
| `npx --yes vercel@69 login` | `npx --yes vercel@69 whoami` |
| `gcloud auth login` | `gcloud config get-value account` |

Give them one message with the codes and addresses your commands printed:

> Three sign-ins, then I work alone for a while.
> 1. **GitHub:** open (address) and enter (code).
> 2. **Vercel:** open (address) and approve it. The code there should be (code, at the end of the address).
> 3. **Google:** a window opened (or open: address). Use the account your clips and YouTube channel should be in.
> 4. If you've never used Google Cloud, also open https://console.cloud.google.com with that same account and accept its terms. You don't need to add a card.

**Fails?** `gh` says it can't open a browser: they open the address themselves. Google shows the wrong account: `gcloud auth login` again.

## 3. The page and the Google project (you)

**3a. Their own repository.** Look first: `gh repo view clip-drop`. "Could not resolve to a Repository" is the good answer. If they have one, don't touch it: decide on another REPO_NAME, such as `my-clips`, and tell them, because it becomes part of the page's address. Otherwise REPO_NAME is `clip-drop`. The Google app, the Drive folder and the store are called clip-drop either way.

Also tell them if they have other GitHub Pages sites: all of `USER.github.io` counts as one site for the sign-in, so a page there with somebody else's code in it could use it.

The new repository starts with one commit of its own, so nothing of the source's history or settings goes along.

```
gh auth setup-git
git checkout --orphan fresh
git remote rename origin source
gh repo create REPO_NAME --public --source . --remote origin
node setup/setup.mjs begin "FIRST NAME"
```

(If `gh repo create` fails, fix that and go on from that line. The two before it are done.) `begin` takes out every setting of the copy you started from and prints this page's own addresses. **Keep that list**: part 4 needs it.

Git signs each commit with a name and an email, and both are public. Set them for this folder only: the first name, and the private email GitHub gives, which this prints: `gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"'`

```
git config user.name "FIRST NAME"
git config user.email "THAT_EMAIL"
git add -A
git commit -m "My clip page"
git branch -M main
git push -u origin main
node setup/setup.mjs pages
node setup/setup.mjs check page
```

**Check:** `ok    page`. A new page can take GitHub several minutes: run the check again. The page itself says that the clips didn't load. That's right for now.
**Fails?** 404 for longer than ten minutes: `gh api repos/USER/REPO_NAME/pages/builds/latest` says why.

**3b. The Google project.** Make up a PROJECT_ID of 6 to 30 small letters, digits and hyphens that nobody has, like `clip-drop-sam-4821`. It can't contain "google".

```
gcloud projects create PROJECT_ID --name=clip-drop
gcloud services enable drive.googleapis.com youtube.googleapis.com apikeys.googleapis.com --project=PROJECT_ID
gcloud services api-keys create --display-name=clip-drop-page --allowed-referrers="https://USER.github.io/*" --api-target=service=drive.googleapis.com --project=PROJECT_ID
gcloud services api-keys list --project=PROJECT_ID --format="value(name)"
gcloud services api-keys get-key-string NAME_FROM_THE_LIST --project=PROJECT_ID --format="value(keyString)"
node setup/setup.mjs key KEY
```

USER in small letters. No `/clip-drop` before the `*`: browsers send only the first part of the address. `create` shows the key in its answer already. That's fine: this key is public by design, because the page needs it in the open, and the two limits are what keeps it safe. The changed files are committed in part 5.

**Fails?** It speaks of terms of service: they haven't done point 4 in part 2. The id is taken: pick another. No project may be made (a work or school account): they need another Google account.

## 4. PERSON, second time: one Google form

Google lets nobody but a person fill this in: there is no command for it. Put the PROJECT_ID in the three addresses and the printed values in place, and send it as one message. Offer to stay with them step by step if they'd like that better.

> Google wants to know which app this is. It's your own app, for you alone. Three pages, about a dozen boxes. Menus may look a little different.
>
> **Page 1:** `https://console.cloud.google.com/auth/branding?project=PROJECT_ID`
> - Press **Get started**. App name `clip-drop`, your email, **External**, your email again, agree, **Create**.
> - Open **Branding** and add, in this order: the authorized domain (printed), the home page (printed), the privacy policy (printed). Look once more that all three are filled in, or the button on page 2 stays grey. No logo: a logo starts a review. **Save**.
>
> **Page 2:** `https://console.cloud.google.com/auth/audience?project=PROJECT_ID`
> - Press **Publish app** and confirm. It must say **In production**, or your sign-in stops after 7 days.
>
> **Page 3:** `https://console.cloud.google.com/auth/clients?project=PROJECT_ID`
> - **Create client**, type **Web application**, any name.
> - Under **Authorized JavaScript origins** add (printed origin). Under **Authorized redirect URIs** add `http://127.0.0.1:53682`. **Create**.
> - Press **Download JSON** right there. Google shows it only this once. Leave the file in Downloads and don't send it to me or anybody.
>
> Tell me when it's downloaded. Right after that, Google opens one more window and asks for permission, so stay a moment.

**Publish app is grey?** Google does this while Branding lacks the home page, the privacy policy or the domain, without saying which. Have them look those three over and save again. Still grey: put the privacy policy's address in the terms of service box too. Google says that the name doesn't fit the home page: they change the app name to the page's title.

When they say it's done:

```
node setup/setup.mjs client
node setup/setup.mjs folder
```

`client` finds the file, checks both addresses, and moves it out of Downloads to a private settings folder. If it names something that's wrong, they make a new client as it says. `folder` opens Google in their browser and waits for them, so run it in the background, read the address it prints, and tell them:

> Google asks for permission now. It warns that it hasn't verified the app, because the app is yours: press **Advanced**, then **Go to clip-drop**. **Tick both boxes**, Drive and YouTube. (Do this only for an app you set up yourself. No window? Open: address that `folder` printed.) Tell me when it says that you're signed in.

**Check:** `node setup/setup.mjs check settings secrets key folder`, all `ok`.
**Fails?** `redirect_uri_mismatch` in the browser: Google can take from 5 minutes to a few hours after a change, so wait, then run `folder` again. `EADDRINUSE`: an earlier `folder` still waits, stop that one. The key is refused: wait 5 minutes and check again. Drive was left unticked: run `folder` again.

## 5. The passkey server (you)

A small server in their own Vercel account. It remembers which phone and browsers are theirs. Clips never pass through it. Do these in the `server` folder, with a PROJECT_NAME such as `clip-drop-door-USER`, in small letters. If `npx --yes vercel@69 project list` shows that name already, take another. If they have several Vercel teams (`npx --yes vercel@69 teams list`), ask which, and add `--scope TEAM` to `project create` and `link`.

```
npx --yes vercel@69 project create PROJECT_NAME
npx --yes vercel@69 link --yes --project PROJECT_NAME
npx --yes vercel@69 blob create-store clip-drop-owner --access private --environment production --yes
```

Then from the main folder. This hands Vercel five settings, the Google secret among them, and doesn't show it:

```
node setup/setup.mjs vercel
```

Back in `server`:

```
npx --yes vercel@69 deploy --prod --yes
npx --yes vercel@69 inspect DEPLOYMENT_ADDRESS_IT_PRINTED
```

`inspect` lists the project's **aliases**. Take the shortest one that ends in `.vercel.app`. **Never guess it from the project's name:** a name that was taken belongs to a stranger. From the main folder:

```
node setup/setup.mjs server SHORTEST_ALIAS
git add docs/config.js docs/index.html
git commit -m "Add my sign-in server"
git push
node setup/setup.mjs check
```

(Left out part 5? Then run only the last four lines, without the word "server" in the commit.)

**Check:** `ok` everywhere but at `phone`, which comes next. `server` accepts only a server that answers to this very page.
**Fails?**
- *asks for a sign-in*: that's the address of one deployment. Take another alias.
- *no Google secret yet*: `node setup/setup.mjs vercel`, then deploy again. Settings count only for new deployments.
- *belongs to another page*: wrong alias. Read `inspect` again.
- *trouble* or 500: in `server`, `npx --yes vercel@69 logs DEPLOYMENT_ADDRESS`. If it speaks of the store, `npx --yes vercel@69 storage status` must show it connected to production. If not: `npx --yes vercel@69 storage connect clip-drop-owner --environment production --yes`, then deploy again.

## 6. PERSON, third time: the passkey

> Last step. Do it in the browser you'll use for your clips, not in a private window.
> 1. On this computer open (page address)`/keys/` and press **Connect Google**. If the page then says "Google wants to ask you once more", that's normal: press it again. Same account, **Advanced** again if it warns, both boxes ticked.
> 2. A square code appears. Point your iPhone's camera at it and open it in **Safari**.
> 3. Press **Create the passkey** and use Face ID.
>
> Both screens then say that you're in. Tell me what you see.

**Fails?**
- *That Google account doesn't own the clips*: they picked another account than in part 4.
- *The Google secret doesn't fit*: `node setup/setup.mjs vercel`, then deploy again.
- *This code has run out*: ten minutes are over. **Make a new code**.
- Google's window says `origin_mismatch`: the JavaScript origin is missing or too new. See part 4.
- An old "Not yet" or an empty page: reload with Ctrl+F5. Browsers keep the page for ten minutes.

**Check:** `node setup/setup.mjs check`, now `ok` everywhere.

## 7. One real clip, then hand it over

> Now one real clip, one you don't mind being public. Drop it on (page address)`/?owner`, press **Upload**, and open the link it gives on your phone. Does it play?

That is the only real proof that the whole chain works. Only when it plays:

```
node setup/setup.mjs finish
```

It takes the Google secret off this computer. Only if they clearly said yes to question 3, use `finish --keep-for-obs` instead: README.md, "Or let every clip post itself", goes on from there. If its log says "run login again", they sign in once more with `node uploader/upload.mjs login`. Without part 5, `finish` works as well.

Then tell them, in your own words:

- their page's address, and that `/?owner` is their way in and `/keys/` is where devices are let in or taken out;
- that a second browser on the PC gets in with a code from `/keys/`, approved with Face ID;
- the names of the four things you made for them: the GitHub repository, the Google Cloud project, the Vercel project, and the public Drive folder, which is called `clip-drop`;
- that compressing works right on the page, in their browser, with nothing to install, best in Chrome or Edge on a computer;
- that Google deletes a client that isn't used for six months, after a mail 30 days ahead.

**OBS, on Windows:** README.md, parts 7 and 8. The script only saves clips and opens the page after the game. It needs nothing more from this setup.

## If you come back later

`node setup/setup.mjs check` tells how far it is. The settings folder is `%APPDATA%\clip-drop`, or `~/.config/clip-drop` on macOS and Linux. Every step can be run again. After `finish` the secret is gone from this computer. If it's needed again, the person opens the client in Google Cloud, presses **Add secret**, and types the new one into Vercel themselves, as `GOOGLE_CLIENT_SECRET` in the project's settings. Then deploy again. A new secret also means setting up the passkey again at `/keys/`.

## Why these clicks are left

| Left to the person | Why |
|---|---|
| Three sign-ins | GitHub, Vercel and Google each want a person in a browser. [GitHub](https://cli.github.com/manual/gh_auth_login), [Vercel](https://vercel.com/changelog/new-vercel-cli-login-flow) |
| Google's form and the client | Google documents only its console for it, and shut its one interface for making clients, the IAP one, on March 19, 2026. [Clients](https://support.google.com/cloud/answer/15549257), [shutdown](https://docs.cloud.google.com/iap/docs/programmatic-oauth-clients) |
| Publish app | In "Testing" a permission ends after 7 days. [Audience](https://support.google.com/cloud/answer/15549945) |
| Google's permission, twice | Once for this computer to make the folder, once for the page's own server |
| Face ID | A passkey can only be made on the phone it lives on |
