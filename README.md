# IPESG Review — offline PDF reader & assessment app

A web app that installs to the iPad Home Screen and then works with **no internet**.
PDFs, annotations and assessments are stored only on the device (nothing is uploaded).

## Put it on the iPad (once, while online)
1. Host this folder on any HTTPS static host (GitHub Pages, Netlify Drop, Cloudflare Pages…).
   It must be https:// — offline mode doesn't work from a local file.
2. On the iPad, open the address in **Safari** → Share → **Add to Home Screen**.
3. Open it from the Home Screen icon. The header should say "✓ Ready to work offline".
4. Tap **Add PDFs** and import your articles from Files *before* the flight.

## Using it
- **Select** tool: scroll, select text → *Highlight* or *Quote → remarks*.
- **Pen / Highlight / Note / Erase**, colour swatches, Undo. With Apple Pencil, the Pencil draws and the finger scrolls
  (toggle with the hand button).
- **Assess** opens the IPESG form. Everything saves automatically. 150-word limits are counted live.
- Library → **Export Excel** or **CSV** → Save to Files / AirDrop / Mail.
- ⬇ in the reader exports an annotated copy of the PDF.
- ⋯ → back up / restore assessments & annotations (.json).

## Updating the app
After changing any file, bump `VERSION` in `sw.js` so devices fetch the new version (next time they're online).
