# PrintStock — Rapid Stock Take (iPhone Safari)

Companion iPhone web app for **rapid physical stock taking** of your print inventory.

- **Continuous vertical scanning:** Hold your iPhone upright over the vertical barcode on the left edge of your print labels (automatically ignores your shop QR code on the right).
- **Audible beep on every scan:** High supermarket-scanner beep when a print is recorded in stock; low double-buzz for unknown barcodes. *(Make sure your iPhone’s physical Silent switch isn’t muted.)*
- **Auto-saved session:** Counts persist locally in Safari/Home Screen app so switching apps never loses progress.
- **1-tap Export CSV:** Exports `Item Name, Size, Barcode, SKU, Price (GBP), Expected Qty, Counted Qty, Variance, Status` via the iPhone Share Sheet (AirDrop / Save to Files / Mail).
- **Optional Save to GitHub:** If connected with your Read & Write token, updates counted quantities directly in `deanpackerphotography/printstock-inventory`.

## Hosting on GitHub Pages
1. Create a new **Public** repository on GitHub named `printstock-stocktake` (contains only the blank UI — zero stock data).
2. Upload all files inside this folder (`index.html`, `styles.css`, `app.js`, `config.js`, `manifest.webmanifest`, `README.md`, and `images/app-icon.svg`).
3. Enable **Settings → Pages → Branch: `main` / `/ (root)` → Save**.
4. Open `https://deanpackerphotography.github.io/printstock-stocktake/` in **iPhone Safari** and tap **Share → Add to Home Screen** (it has its own emerald checkmark icon named **Stock Take**).
