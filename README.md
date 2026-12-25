# KB CINEMATIC

Live site: https://kb-cinematic.kbcinematickb.workers.dev

This is a standalone Cloudflare Workers app for KB CINEMATIC. It provides the public studio page, private client video links, one included viewing session per film, configurable replay prices, studio-uploaded payment QR images, and a per-film replay approval button. Approval unlocks unlimited later viewing for that film.

## Deployed Cloudflare resources

- Worker: `kb-cinematic` (`https://kb-cinematic.kbcinematickb.workers.dev`)
- D1 database: `kb-cinematic-data` (schema in `schema.sql`)
- R2 bucket: `kb-cinematic-videos` (private; public access stays disabled)

The studio dashboard is at `/` → **Studio login**. After uploading a film, copy its individual `/watch/<private-token>` link and send it directly to that client. Do not publish private film links publicly.

## Finish private dashboard setup

The public site is deployed. The admin dashboard requires these two secrets in Cloudflare:

1. Open **Workers & Pages → kb-cinematic → Settings → Variables and Secrets**.
2. Add a secret named `ADMIN_PASSWORD` and enter a strong password chosen by the studio owner.
3. Add a secret named `SESSION_SECRET` with a long random value. Generate one locally in PowerShell with:

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```

4. Select **Deploy** in the dashboard to publish the secret changes.
5. Open the live site and sign in using the password entered as `ADMIN_PASSWORD`.

Never put either value in this repository, the public website, or a customer message. Do not send the admin password in chat.

## Video and payment flow

- Uploads go to the private R2 bucket in 10 MiB chunks through the Worker; no public video URL is created.
- Each film has its own random share link. The included first viewing starts a time-limited stream session; the link itself remains available so a client can request a paid replay.
- After the studio confirms payment and taps **Approve replay** beside the film, replay access stays unlocked for that film and later viewing sessions do not consume more credits.
- The browser's built-in video download control is hidden. This is a deterrent, not DRM; a viewer can still capture the screen or use other recording tools.
- Stream sessions now remain usable while active and expire after six hours without activity. The stream endpoint supports byte-range requests, including suffix ranges, so browsers can seek and resume playback.
- For broad phone and browser compatibility, export videos as MP4 with H.264 video and AAC audio. The site stores the uploaded file as-is; it does not transcode unsupported codecs.
- Replay price is set per film in Indian rupees when the film link is created. Existing film prices can be changed with **Set amount** in the studio dashboard.
- Upload one official payment QR image for each film in the studio dashboard. On the client page, **Pay ₹amount · Show QR** displays the latest QR image uploaded for that film. Replacing the QR updates the same private link. The client enters the displayed price in their UPI app and checks the recipient before confirming. The QR image may not prefill the amount.
- This version does **not** receive payment confirmation automatically. The client does not submit a UTR or wait in a payment-request queue. The studio checks the receiving account and taps **Approve replay** beside the correct film only after the full price is credited; the client then refreshes the film link. Underpayments must not be approved.
- A failed UPI security check happens in the sender/receiver payment app or bank; the website cannot override it. If payments from multiple apps are declined, the receiving account holder should verify the account and contact their bank/UPI provider before accepting payments.
- The studio dashboard has a **Delete** action for each film. After confirmation, it permanently deletes the film entry, private link, stored video, and associated payment/play-session records.
- The public studio page has a Skiper UI-inspired visual refresh implemented with the existing vanilla HTML/CSS/JavaScript. It adds CSS motion and responsive navigation without a React conversion or new runtime dependency.
- A private link is a bearer link: anyone who receives a forwarded link can try to use it. Share it only with its intended client.

## Local deployment

Requires Node.js and npm. Install dependencies once, then deploy:

```powershell
npm install
npm run deploy
```

Cloudflare resources are configured in `wrangler.jsonc`. Do not add secrets to that file. `robots.txt` and `sitemap.xml` point search engines to the public studio page and exclude private watch links. To request Google indexing, create a Google Search Console property for the live URL and submit `/sitemap.xml`; indexing and ranking are controlled by Google and are not guaranteed.
