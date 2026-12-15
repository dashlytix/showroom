# Dashlytix showroom

Tableau data apps you can try in the browser, with no Tableau sign-in.

**See the demos: https://dashlytix.github.io/showroom/**

| Demo | What it does | Data |
|---|---|---|
| [Report Builder](https://dashlytix.github.io/showroom/table-builder/) | Build your own table: pick fields, pivot, total, filter and sort, then copy the result to Excel or download a CSV | Tableau's Superstore sample |

Everything here runs on sample data. There's no client data in this repo.

## How it works

A Tableau data app is a small web app that runs inside a Tableau workbook and queries a published data source. These copies run the same app code outside Tableau, with two files taking Tableau's place:

- **`data.js`**, in each app's folder, holds the sample data.
- **`shared/tableau-standin.js`** answers the app's queries from that data. It does the filtering, grouping, totals and sorting in the browser, following Tableau's rules.

The Report Builder's numbers were checked against the same queries on Tableau Cloud.

Features that need Tableau itself are left out. In the Report Builder, that's saving a table as a custom view.

## What's in the repo

```txt
index.html                  the page that lists the demos
shared/tableau-standin.js   stands in for Tableau, used by every app
table-builder/              the Report Builder: page, code, styles, fonts and data
```

## Running it locally

Any static web server will do. With Python installed, run this from the repo folder:

```powershell
python -m http.server 8000
```

Then open http://localhost:8000/table-builder/.

## Making changes

The app folders and `shared/` are built from a separate private repo, so edits made to them here are lost at the next build. `index.html` and the docs are edited here. GitHub Pages publishes from `main`, so changes go through a pull request.

## Credits

- The approach follows jacro28's [Hevy Training Explorer](https://github.com/jacro28/hevy-training-explorer-web), which showed how to run a Tableau data app as a static site.
- Superstore is Tableau's sample data.
- Fonts are used under the SIL Open Font License. The licence texts are in `table-builder/fonts/`.

Made by [Dashlytix](https://dashlytix.com).
