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
- `src/practice/` — 处方路由（进入 > 归因 > 音准，JSON 规则式）
- `src/main.ts` — 完整闭环：选曲选声部 → 分声部跟练（混音台/引导三档渐撤/小节循环）→
  跟唱侦错（音准/进入/偏向声部 + 延迟校准）→ K歌式复盘 → 处方练习 → 无引导复测

## 谱子扫描（OMR 辅助导入）

```bash
npm run omr   # 起 OMR 服务（另开终端，与 npm run dev 并行）
```

页面「扫描导入」支持 PDF / 照片。引擎自动探测：Audiveris（扫描件/PDF 首选）→
homr（手机拍照首选，已装 uvx 即可用，首次运行自动下载模型）→ oemer。
识别结果**必须人工校对**：导出 MusicXML → MuseScore 改错 → 重新导入（提案红线：
参考谱错一个音，系统会把唱对的判成错）。

## 操作速查

- 点乐谱任意小节 = 定位；**shift+点击两次 = 设循环区间**
- 引导下拉：全引导 → 弱引导 → 无引导（复测，命中 ≥70% 通过）
- 首次使用先点"延迟校准"（蓝牙耳机必须）
