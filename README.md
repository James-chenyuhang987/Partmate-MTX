### 本项目获得MTX2026青少年腾讯音乐科技项目“最具创新力作品”奖项 
### 本团队荣获 “最具创新力小组”奖项

# 声伴 PartMate

合唱团的分声部 AI 陪练。团员在家跟着自己的声部练，AI 按乐句标出音准、节奏与进入错误。

## 运行

```bash
npm install
npm run dev    # http://localhost:5173
npm test       # 366 个单元测试（vendored 检测/播放管线 + 判定/处方/本地录音库）
```

## 结构

- `src/vendor/sing-attune/` — 从 [sing-attune](https://github.com/leonarduk/sing-attune)（Apache-2.0）搬入的播放引擎、谱面光标、点谱定位、乐句判定、稳定音检测，见 `NOTICE`
- `src/score/` — 客户端 MusicXML → ScoreModel 解析（替代上游的 Python 后端）
- `src/pitch/mic-source.ts` — pitchy 实时音高检测（替代上游的 CREPE WebSocket 后端）
- `src/practice/` — 处方路由（进入 > 归因 > 音准，JSON 规则式）
- `src/profile/` — 个人项目：本机录音库（IndexedDB）与「我的跟唱录音」页
- `src/main.ts` — 完整闭环：选曲选声部 → 分声部跟练（混音台/引导三档渐撤/小节循环）→
  跟唱侦错（音准/进入/偏向声部 + 延迟校准）→ K歌式复盘 → 处方练习 → 无引导复测

## 登录与个人项目

首次进入要先填名字（**无密码、无手机号**），名字存 localStorage，同时作为：
指挥端上报的身份、本机录音的归档键。首页右上角可随时「切换用户」。

首页第四张卡「个人项目」是本机录音库：每次跟唱结束自动在这台设备上留一份录音，
可试听 / 导出 / 删除 / 清空。这些录音**从不上传**——要给指挥听，仍需在「练习反馈」
页单独点「提交给指挥」。存储走 IndexedDB（Blob 进不了 localStorage），每人保留
最近 60 遍、上限 400MB，超出后自动删最旧的；隐私模式下浏览器禁用 IDB，页面会
显示提示并降级，主训练流程不受影响。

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
