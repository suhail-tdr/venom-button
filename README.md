# Venom Button Animation

A black fluid Venom button that stretches gooey tendrils toward your cursor — like the symbiote reaching for a host.

Built with WebGL2, HTML, CSS and JavaScript. No libraries, no build step. Just open `index.html` in a browser.

## Files

- `index.html` — the page, button and canvas
- `style.css` — layout, pill, hint and face styling
- `script.js` — WebGL2 fluid simulation, tendrils, grab, splash and idle life

Keep all three files in the same folder.

## How to run

1. Download `index.html`, `style.css` and `script.js`
2. Put them together in one folder
3. Open `index.html` in a browser

That's it. Works on desktop and mobile.

## What it does

- **Magnetic pull** — move your cursor near the button and the whole button slides toward it, stronger the closer you get
- **Reaching tendrils** — a fan of tendrils reaches out for your cursor before it grabs
- **Grab** — 10 tentacles latch onto your cursor, in mixed thick and thin sizes, each sagging and wriggling on its own
- **Realistic goo** — tendrils swell at the root, taper to a point, pulse, curl, and branch at the tips. Pull too far and they snap loose one by one with droplets
- **Idle life** — when you leave it alone it breathes, drifts on a wandering path, sloshes and squash-stretches, feelers form around the edge, bulges crawl under the skin, and a drip gathers and falls
- **Idle face** — every few seconds the jagged white eyes open for a few seconds, blink slowly, and a small sharp-toothed grin opens under them, then closes. They shut immediately when you come near
- **Click splash** — clicking bursts a crown of goo spikes, droplets in two waves, splatters, and pill-shaped shockwave rings. Rapid clicks splash harder
- **Multi-touch** — every finger grabs, with a shared goo budget so it doesn't explode into a spiky crown. With two or more fingers the tendrils pull taut and firm, and tapping one finger only lets go of that finger

## Notes

- Needs WebGL2. If WebGL2 is unavailable, a plain black CSS pill is shown instead.
- The button label is "VENOM BUTTON".
- Original concept: Venom Button Animation | @coding.stella
