# Valley of Lanterns

A walkable Japanese valley at blue hour, made entirely in code. Wake under the cherry trees, let one sky lantern go, and the whole valley answers.

![The full lantern ascent over the river, the riverside town and the pagoda](docs/media/real_06_full_ascent_payoff.png)

**[Play it in the browser](https://letazancode.com/play/valley-of-lanterns/)** · [More free assets](https://letazancode.com/free-assets#valley-of-lanterns)

![The vermilion torii gate, cherry blossoms, and the first lantern waiting before launch](docs/media/real_01_cold_spawn.png)

## Highlights

- **100% procedural.** Three.js `0.188.0`, WebGL 2 and Web Audio. No external 3D models, textures or audio files.
- **A first-person awakening.** Your eyes blink open twice, focus, and you stand up into the scene with no cut.
- **One lantern starts the festival.** Release it and four staggered waves of sky lanterns rise: near shore, riverbank, hillside and pagoda.
- **A planar-reflected river** that carries the light of the lanterns and the town.
- **Desktop and touch.** Keyboard and mouse, or two thumbs on a phone.
- **Easy to tune.** Movement speeds and festival pacing live in [src/config.js](src/config.js).

## Controls

| Action | Desktop | Touch |
| --- | --- | --- |
| Walk | `W` `A` `S` `D` or arrow keys | Drag on the left half |
| Run (toggle) | Press `Shift` to toggle Run on or off | Tap the Run button, or drag farther |
| Look | Mouse (pointer lock), or drag | Drag on the right half |
| Release a sky lantern nearby | `E` or click | Tap |
| Skip the awakening | `Space` or `Enter` | Tap |
| Pause / Pace / Sound / Quality | `Esc` | Pause button (appears when you touch) |

Open the Pause menu (`Esc`) to switch between **Pace Normal** (`1.0x`) and **Pace Fast** (`2.2x`) for faster lantern waves. Add `?skipIntro=1` to the address to start without the awakening.

## Load time

The first load is not instant. Your browser compiles the WebGL 2 shaders, generates 11 procedural texture sets, builds the valley geometry, and prepares the audio buffers before you can enter. A cold load took about 24 to 30 seconds on a desktop with an RTX 4070 (most of that time is first-run shader warm-up). Slower devices take longer.

## Configuration

Edit `MOVEMENT` and `PACING` in [src/config.js](src/config.js) to customize walk speed (`3.2 m/s`), run speed (`6.2 m/s`), look sensitivity, and festival wave timing.

## Quick start

You need a current Node.js release and a browser with WebGL 2.

```bash
npm install
npm run dev       # http://127.0.0.1:5214/
npm run build     # writes dist/
npm run preview   # serves dist/ on the same port
```

The build uses relative paths, so you can host `dist/` in any subfolder.

## License

[MIT](LICENSE) © 2026 letazancode
