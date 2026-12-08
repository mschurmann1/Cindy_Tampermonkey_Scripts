# Cindy's Tampermonkey Scripts

Grading userscripts set up for Cindy Roberts, with a landing page at
https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/

Each script has update lines pointing to this site, so Tampermonkey installs new versions
on its own about once a day.

## Files

* `index.html` is the landing page. It builds one card per script from `scripts.json`.
* `tampermonkey-setup.html` is the one time Tampermonkey setup guide.
* `scripts.json` is the list of scripts shown on the landing page.
* `*.user.js` are the scripts themselves.

## Adding a script

1. Name the file in lowercase with hyphens, ending in `.user.js`.
2. Copy an entry in `scripts.json`, paste it before the closing `]`, and change the text.
   Put a comma between entries, but not after the last one.
3. Upload both files (Add file, Upload files, Commit changes).

## Updating a script

Raise the `@version` number and upload the file with the same name. Tampermonkey picks it up within about a day.
New scripts need two lines under `@version` so they update too:

```
// @downloadURL  https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/<file name>
// @updateURL    https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/<file name>
```
Keep the `@name` and `@namespace` lines the same so the new version replaces the old one.
