# CLAUDE.md

Static copies of Dashlytix data apps, served by GitHub Pages at https://dashlytix.github.io/showroom/.

- **This repo is public.** Sample data only. No client names, client data, branding, credentials or private URLs. Deleting a file later leaves it in the history.
- **App folders and `shared/` are built, not edited.** The build script (`build_showroom.py`) lives in the private repo the apps are built in. Change the app or the stand-in there, rebuild, then commit the result here.
- `shared/tableau-standin.js` stands in for Tableau's Extensions API and serves every app. A change to it affects all of them, so test each one.
- `index.html`, `README.md`, this file, `.nojekyll` and `.gitattributes` are edited here. Add each new app to `index.html` and the table in `README.md`.
- **Keep every path relative.** The site is served under `/showroom/`, so a path starting with `/` won't load.
- Pages deploys from `main`, so merging publishes. Use a branch and a pull request for changes. No force pushes.
- Australian spelling, no em dashes.
