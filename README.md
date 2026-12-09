# Live Styler

Change any website's look live, keep it saved, and export it as a CSS theme file.
Made for theming YayHooray, but it works on any site.

## What it does
- **🎨 Colors:** lists the site's named color and font settings (CSS variables), grouped,
  with a color picker for each. The page changes as you drag. On YayHooray you can also
  **start from a built-in theme** (Dark, Solarized, Vaporwave…) and tweak it.
  **🖱 Point at something** shows, while you hover the page, which settings are used
  there; click to pin them. Or right-click → **Show colors of this element**.
- **🎯 Element:** right-click anything on a page → **Edit style of this element**, or use
  **Pick an element** in the panel. Clicking a word or link picks the box around it; the
  path at the top lets you go to a bigger box. **✨ Style it** has visual controls:
  background and text color, border, round corners, padding, opacity, shadow and glow,
  effects (blur, brightness, contrast, saturation, grayscale, hue shift, sepia, invert,
  glass blur), rotate and scale. Below that you see the site's own CSS rules and can
  change any value. Colors that come from a site setting show a 🎨 chip that takes you
  to that setting, so you change it everywhere at once.
- **Color picker:** color square, hue and transparency sliders, hex (with transparency),
  a saved palette shared across sites, and linear/radial gradients.
- **📄 CSS & Save:** everything saves automatically, per site. **Export .css** downloads a
  theme file with just your changes; **Copy** puts it on the clipboard; **Import .css**
  loads someone else's theme. There's also a box for any extra CSS, applied live.
- The **On** switch at the top turns your changes off and on, to compare with the original.

Open or close the panel with the toolbar button or **Alt+Shift+S**.

## Get the files
On GitHub, click **Code → Download ZIP** and unzip it somewhere you'll keep it.

## Install in Firefox (to try it)
Needs Firefox 140 or newer.
1. Open `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on…** and choose `manifest.json` in this folder.
3. Firefox puts the new button under the **puzzle piece** in the toolbar. Click the puzzle
   piece, then the gear next to Live Styler → **Pin to Toolbar**.
4. If the panel doesn't open on a page: open `about:addons` → Live Styler → **Permissions**
   and turn on access to all websites.

A temporary add-on is removed when Firefox restarts (your saved styles stay). To keep it
installed for good, it has to be signed by Mozilla. That's free and can stay private:
zip this folder's contents, upload it at <https://addons.mozilla.org/developers/> as
**"On your own"**, and install the signed file you get back.

## Install in Chrome or Edge
1. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder.

## Notes
- All your styles are stored only in your browser. Nothing is sent anywhere. The extension
  downloads a site's stylesheets only to read the rules, like the browser does anyway.
- Your changes are written with `!important`, so they win over the site's own CSS, and the
  exported file looks exactly like what you saw.
- Browser pages (settings, add-on stores) can't be styled; browsers don't allow it.
