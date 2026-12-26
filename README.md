# Bühlmann, explained with sliders

An interactive page that shows how the Bühlmann ZHL-16C decompression model works, and what gradient factors (GF-Low and GF-High) change. Move a slider and see the dive profile and the sixteen tissue compartments respond. Or draw your own multi-level dive: click in the chart to add a level, drag its corners, and the stops follow.

> [!WARNING]
> This project explains a model. It is **not a dive planner**. Never use its numbers for a real dive. Dive within your training, with a proper planner or dive computer.

**Status:** in development, nothing is released yet.

## How it works

- Plain HTML, CSS and JavaScript modules, without a build step or runtime dependencies.
- All calculations run in the browser.
- The model is in [`site/js/engine.js`](site/js/engine.js), separate from the page.
- The page loads nothing from other servers, sets no cookies and collects no data. Your language, theme and mode are kept in your own browser.
- [`main.go`](main.go) is a small web server that carries the site inside one program, for the Docker image.

## The model

- ZHL-16C, nitrogen only (air and nitrox), with a 5-minute first compartment.
- Loading and unloading use the Schreiner equation, with 0.0627 bar water vapour pressure.
- A gradient factor is a fraction of the difference between ambient pressure and the M-value. GF-Low applies at the first stop, GF-High at the surface, with a straight line in between.
- GF-High decides the no-stop limit.
- Stops are 3 m apart and last whole minutes. Bottom time includes the descent.
- You leave a stop as soon as the ceiling has reached the next one.
- Oxygen exposure (CNS) follows the NOAA limits for a single dive, without recovery during the dive.

Compartments are mathematical, not real organs. A lower GF-Low gives deeper stops, but that has not been shown to be safer.

## Checked against

The tests compare the engine with dives computed by [DecoTengu](https://wrobell.dcmod.org/decotengu/), an independent program:

- 110 no-stop limits on nitrox: all equal to the minute.
- About 300 stop schedules on air and nitrox: more than 92% equal. In the rest DecoTengu starts one stop deeper, and the total differs by at most 3 minutes.

Equal to another program does not mean safe to dive.

## Run locally

Any static file server works, for example with Python:

```sh
python -m http.server 8770 --bind 127.0.0.1 --directory site
```

Then open <http://localhost:8770>.

Run the tests with [Node.js](https://nodejs.org) (nothing to install) and [Go](https://go.dev):

```sh
node --test
go test ./...
```

## Run with Docker

Copy [`compose.example.yml`](compose.example.yml) to `compose.yml`, fill in the version, and start it with `docker compose up -d`. The container serves plain HTTP on port 8080, runs without root rights and stores nothing. Put a reverse proxy with HTTPS in front of it.

A version tag such as `v1.0.0` makes GitHub Actions test, build and publish the image for amd64 and arm64.

## Sources

- [Bühlmann decompression algorithm](https://en.wikipedia.org/wiki/B%C3%BChlmann_decompression_algorithm) (coefficients)
- [DecoTengu](https://wrobell.dcmod.org/decotengu/model.html) (formulas and reference dives)
- [decojs](https://github.com/matej-hron/decojs) (MIT), whose test data holds the DecoTengu dives used here
- [Gradient Factors in a Post-Deep Stops World](https://indepthmag.com/gradient-factors-in-a-post-deep-stops-world/), David Doolette

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). The font [Archivo](https://github.com/Omnibus-Type/Archivo) has its own licence, the [SIL Open Font License](site/fonts/OFL.txt).
