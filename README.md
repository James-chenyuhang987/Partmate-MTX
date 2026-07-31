# 声伴 PartMate

合唱团的分声部 AI 陪练。团员在家跟着自己的声部练，AI 按乐句标出音准、节奏与进入错误。

## 运行

```bash
npm install
npm run dev    # http://localhost:5173
npm test       # 80 个单元测试（vendored 检测/播放管线）
```

## 结构

- `src/vendor/sing-attune/` — 从 [sing-attune](https://github.com/leonarduk/sing-attune)（Apache-2.0）搬入的播放引擎、谱面光标、点谱定位、乐句判定、稳定音检测，见 `NOTICE`
- `src/score/` — 客户端 MusicXML → ScoreModel 解析（替代上游的 Python 后端）
- `src/pitch/mic-source.ts` — pitchy 实时音高检测（替代上游的 CREPE WebSocket 后端）
- `src/main.ts` — Day-1 原型：选曲 → 选声部 → 分声部混音播放 → 谱面跟随/点谱定位 → 跟唱实时反馈 → 乐句汇总
