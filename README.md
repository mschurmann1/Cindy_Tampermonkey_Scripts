# Cindy's Tampermonkey Scripts

Grading userscripts set up for Cindy Roberts, with a landing page at
https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/

These scripts have no update lines, so Tampermonkey does not update them on its own.
To get a new version, click the script's Install button on the landing page again.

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

Raise the `@version` number, upload the file with the same name, and let Cindy know to click Install again.
Keep the `@name` and `@namespace` lines the same so the new version replaces the old one.
