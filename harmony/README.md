# harmony — 自动和声

上传一首歌 → 分离人声 → 转谱/编排 → 渲染和声 →（可选 AI 换声）→ 混音输出。
线上挂在 `partmate.bnds.fun/harmony/`（VPS `/opt/harmony`，systemd `harmony.service`，nginx 子路径反代 8018）。

## 管线

```
song → MVSep API 分离 (BS Roformer) → pyin 转谱 + key/和弦/节拍检测
     → 规则 planner (段落递进/声部分工/逐乐句音程/句尾回声)
     → stretch 渲染 (乐句 gate + 移调库)
     → SVC 换声 (seed-vc: 本地 MPS / Modal A10G / skip)
     → BGV 链混音 (原曲做底 + 门控 + 对齐)
```

## 跑一首

```bash
SEP=mvsep SVC=skip ./auto_harmony.sh song.mp3 out/
# SEP:  mvsep(默认, 需 .mvsep_token) | demucs(本地, 需 conda audio 环境)
# SVC:  local(本地 seed-vc) | modal(云 A10G, 先 modal deploy modal_svc.py) | skip(纯规则)
# AUDIO/SEEDVC 环境变量可指定 python 解释器 (默认 miniconda 环境)
```

输出 `out/final/MIX.mp3`（成品）与 `BGV.mp3`（纯和声）。

## Web UI

`uvicorn webapp:app --port 8018` — 上传/进度/试听/下载，任务落盘 `jobs/`，无数据库，串行队列。

## 密钥

- `.mvsep_token` — MVSep API key（gitignore，放脚本同目录）
- Modal — `modal token set` 后 `modal deploy modal_svc.py`

## 已知边界

- sections 靠伴奏能量粗分；voice leading 未做；SVC 整轨转换（只转有声段可提速一半）
- 免费档 MVSep 输出 mp3 有轻微噪底——被"原曲做底 + RAW 掩膜门控"的混音方式天然屏蔽
