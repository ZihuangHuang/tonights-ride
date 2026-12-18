# 今晚骑行 (Tonight's Ride)

**Live:** https://zihuanghuang.github.io/tonights-ride/

A web app for night cyclists, entirely in Simplified Chinese. It has two halves:

- **Before the ride:** is tonight good for riding, and what to expect at the time he will actually be out.
- **During the ride:** heart rate and cadence (RPM) from Bluetooth sensors, on a big, glove-friendly screen.

It is a set of static files with no server code, no build step and no accounts. All his data stays on his phone.

## What's in it

**今晚 (Tonight)**: he picks a departure time and ride length, and gets:

- **A verdict:** good to go / ride with care / don't go, with the reasons.
- **A sky strip across the ride:** daylight fading to dark, hourly wind arrows with force, and temperature at the start vs. at the finish.
- **Wind:** direction and force. If he has imported his usual loop, it also says which way round to ride it so the last stretch home is downwind, not into the wind.
- **What to wear:** based on the coldest point of the ride, adjusted for wind chill and a temperature drop on the way home.
- **Moon and darkness:** phase, whether the moon is up during the ride, whether clouds hide it, and when it gets dark.
- **Road risks:** rain, storms, fog and visibility, ice and frost (including rain earlier in the day followed by sub-zero temperatures), wind, and extreme cold or heat.
- **Light batteries:** remaining run time of each light compared with this ride, with an "已充满" (charged) button.
- **A pre-ride checklist** that resets daily.

**骑行 (Ride)**:

- **Sensors:** connects a Bluetooth heart-rate strap, and a cadence sensor, speed sensor or power meter.
- **Heart rate:** shown with its training zone (Z1–Z5) and a zone bar.
- **Cadence:** shown against his target range, with a hint to shift gear when it's too low or too high.
- **Time, distance and speed:** from the wheel sensor if he has one, otherwise from GPS. Power shows too if he uses a power meter.
- **Voice cues in Mandarin:** a progress report every N minutes, and an alarm when his heart rate stays above his limit.
- **红光模式 (red-light mode):** turns the whole screen dark red to protect night vision.
- **Safe ending:** long-press to end, so bumps can't stop the ride by accident.
- **Crash recovery:** if the browser is closed mid-ride, the ride comes back paused.
- **Ride summary:** zone breakdown, and a GPX export with heart rate and cadence that Strava, Garmin Connect and 行者 can import.

**记录 (History)**: past rides with weekly and monthly totals.

**设置 (Settings)**:

- Location
- Age, max heart rate and the heart-rate alarm
- Cadence target and wheel size
- Lights
- Loops (import GPX or TCX)
- Voice
- 演示模式 (demo mode): simulated sensors and GPS, for trying it out without hardware
- Backup and restore

## Putting it on his phone

Bluetooth and GPS only work on **HTTPS** pages, so the folder needs to be on a static host. Any of these work, and all are free:

- **GitHub Pages:** create a repository and upload the *contents* of this folder, so that `index.html` is at the top level. Then go to Settings → Pages → Deploy from branch → `main` / root. The address will be `https://<you>.github.io/<repo>/`.
- **Netlify:** sign in and drag the folder onto app.netlify.com/drop.
- **Cloudflare Pages:** create a project and upload the folder.

**If your father lives in mainland China:** github.io, netlify.app and pages.dev can be slow or blocked there, so open the link on his phone before relying on it. After it loads once, the app itself works offline. Only the weather needs a connection, and it comes from Open-Meteo (api.open-meteo.com), which is worth checking from his phone too.

Then on his phone:

- **Android:** open the link in **Chrome**, then ⋮ → 添加到主屏幕 / 安装应用. The sensors work in Chrome.
  - In mainland China, Chrome may need to be installed from Google's own APK, because the Play Store isn't available there.
  - Don't use WeChat's built-in browser: it can't use Bluetooth.
- **iPhone:** everything except the sensors works in Safari (Share → 添加到主屏幕). Apple doesn't allow web pages to use Bluetooth, so for heart rate and cadence he'd open the link in the **Bluefy** browser from the App Store instead.

## Sensors

Any heart-rate strap, cadence/speed sensor or power meter that supports **Bluetooth** works; most current ones do. Sensors that only speak ANT+ won't connect.

- **One connection at a time:** a Bluetooth sensor usually connects to one phone or app at a time, so if it's paired to a bike computer over Bluetooth, disconnect it there first.
- **Watches:** if he uses a watch for heart rate instead of a strap, it only works if the watch can broadcast heart rate over Bluetooth. Some Garmin models can; Apple Watch can't.

## Good to know

- **Keep the screen on during rides.** Phones pause web pages when the screen locks. The app keeps the screen awake while recording, but the phone should be on the handlebar with the app in front.
- **Times follow the riding location's time zone.** That way you can check his city's conditions from another time zone and see his local times.
- **Light run time is an estimate.** Enter each light's run time at the brightness he uses. Each ride subtracts its length; tapping 已充满 resets it. The two lights start with sample values that he should replace.
- **Heart-rate zones** are % of max heart rate. Max HR is estimated from age (208 − 0.7 × age) unless he enters his measured maximum.
- **Loop direction:** for each direction, the app works out the headwind over the last third of the loop, using the forecast for the time he'd reach each part.
- **Forecast range:** today and the next two days.
- **Data storage:** everything is kept in the phone's browser storage. Settings → 导出备份 saves a backup file before he changes phones.

## Try it on your computer

```bash
cd tonights-ride
python3 -m http.server 8000
```

Open http://localhost:8000, set a city, then turn on 演示模式 (demo mode) in 设置 to try the ride screen with simulated sensors.

## Files

| File | What it does |
|---|---|
| `index.html`, `style.css` | The four pages and their look |
| `js/app.js` | Screens, ride recording, history and settings |
| `js/wx.js` | Weather download and all the pre-ride judgements |
| `js/astro.js` | Sun and moon positions (adapted from SunCalc, BSD licence) |
| `js/ble.js` | Bluetooth heart rate, cadence/speed and power sensors |
| `js/util.js` | Time zones, formatting and small helpers |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline support and installing to the home screen |
| `使用说明.md` | Short user guide in Chinese for your father |

To update the app later, upload the changed files. His phone picks them up the next time he opens it with a connection.

Weather data: [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0).
