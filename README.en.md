# PartMate 声伴

[简体中文](README.md) · **English**　|　James Chen · [MIT License](LICENSE)

## 🏆 MTX 2026 Awards

**青少年腾讯音乐科技项目** · Tencent Music Technology Program for Youth

| Recipient | Award |
| --- | --- |
| PartMate | **Most Innovative Work** · 最具创新力作品 |
| PartMate team | **Most Innovative Team** · 最具创新力小组 |

PartMate helps choir singers learn to hold their part against the other voices. Start with your own line in the foreground, gradually turn it down, then sing it with only the other parts playing. Conductors can use a measure-by-measure heatmap to decide which passages to rehearse together.

## Try four measures of *Farewell* (送别)

The interface is in Chinese. The labels below match the controls in the app.

1. Enter your name, open **团员练习端** (singer practice), and select **加载《送别》** (load *Farewell*). Choose soprano, alto, tenor, or bass. You can also import your own MusicXML score (`.xml`, `.musicxml`, or `.mxl`).
2. Put on headphones and allow microphone access. For your first session, select **延迟校准** (latency calibration) and clap along with eight clicks. This is especially useful with Bluetooth headphones.
3. Select **开始跟唱** (start singing). When you finish, open **练习反馈** (feedback) to review pitch, entrances, and rhythm. Look for missed notes and places where you drifted toward another part.
4. Open **专项练习** (targeted practice) to repeat a difficult passage. Click any measure to jump to it, or hold **Shift** and click the first and last measures to loop a passage.
5. Move from **全引导** (full guide) to **弱引导** (reduced guide), then try **无引导复测** (unguided retest). The retest restores the original key and tempo and mutes your part. You pass when **at least 70%** of pitch samples fall within 50 cents of the target.

## Run locally

Use Node.js 22 and npm to match the project’s Docker build. Run these commands from the repository root.

```bash
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) or the URL printed in your terminal. The sample score, MusicXML import, scoring, and targeted exercises run in the browser without an API key.

### Conductor dashboard, score scanning, and AI feedback

Keep the frontend running and start `npm run omr` in a second terminal. Vite forwards `/api` requests to the local service on port 8017.

- **Conductor dashboard** groups results by piece and voice part. Conductors can review the heatmap and listen to recordings that singers choose to share.
- **Score scanning** accepts PDFs and photos. The service checks for Audiveris, homr via `uvx`, then oemer, in that order. Use Audiveris for multipage PDFs. Export the recognized MusicXML, proofread it in MuseScore, and reimport it before singing. A wrong note in the score will affect the assessment.
- **AI feedback** explains practice results. To enable it, copy [`.env.example`](.env.example) to `.env` and set the model details and API key before starting the service. Local rules determine scores and select exercises.

**Harmony Workshop** runs as a separate [Python service](harmony/README.md). Route `/harmony/` requests to that service. It separates lead vocals, arranges backing vocals, and exports both a full mix and an isolated backing track.

## Recordings and scores

- **Local recordings** are stored under your name in the browser’s IndexedDB. Open **个人项目** (personal projects) to listen, export, or delete takes. Each singer can keep up to 60 takes or 400 MiB, whichever comes first. The oldest takes are removed first. Export any recordings you want to keep before clearing browser data.
- **Sharing audio** is optional. Practice recordings stay on your device unless you select **提交给指挥** (send to conductor) on the feedback screen.
- **Scores** are sent automatically when the service is available. Each report includes your name, piece, voice part, and scores by measure. Transposed takes are excluded from history and reporting. Names identify singers without a password. On shared devices, select **切换用户** (switch user) on the home screen.

## Development and testing

Run `npm test` for unit tests and `npm run build` to check TypeScript types and build the frontend.

If tests fail with `localStorage` errors on Node.js 26, run `NODE_OPTIONS=--no-experimental-webstorage npm test` on macOS or Linux.

| Directory | Purpose |
| --- | --- |
| [src/score](src/score/) · [src/pitch](src/pitch/) | Score parsing and real-time pitch detection with pitchy |
| [src/scoring](src/scoring/) · [src/rhythm](src/rhythm/) · [src/practice](src/practice/) | Scoring criteria, rhythm analysis, and targeted exercises |
| [src/profile](src/profile/) · [src/conductor](src/conductor/) | Local recordings and conductor heatmaps |
| [src/vendor/sing-attune](src/vendor/sing-attune/) | Playback, score cursor, and phrase analysis |
| [server](server/) | Score scanning, practice reports, recording submissions, and AI feedback |

## Author and license

© 2026 **James Chen**. The original code in this project is available under the [MIT License](LICENSE).

Third-party code and assets retain their respective licenses, including [sing-attune](https://github.com/leonarduk/sing-attune) (Apache-2.0) and the FluidR3_GM piano soundfont (CC BY 3.0). See [NOTICE](NOTICE) for credits and license details.
