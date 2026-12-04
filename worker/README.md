# xBloom link maker (Cloudflare Worker)

Turns a CWS recipe into an xBloom share link that opens in the official xBloom app.

1. Create a new xBloom account in the xBloom app with a separate email. Its display
   name and picture are shown to people who open the links, so name it "Coffee Way Standard".
2. Cloudflare dashboard > Workers & Pages > Create > Worker > name it `cws-xbloom` > Deploy.
3. Edit code: replace everything with `xbloom-share.js`, then Deploy.
4. Settings > Variables and Secrets > Add, type Secret:
   `XBLOOM_EMAIL` and `XBLOOM_PASSWORD` (the new account). Deploy.
5. Open `https://cws-xbloom.<your-subdomain>.workers.dev/` - it should show `{"ok":true,...}`.
6. Live at `https://cws-xbloom.amalwahieb.workers.dev/xbloom`, set in `XBLOOM_SHARE_API` in brew.html.
   The "Open in the xBloom app" button stays hidden until this is set.
