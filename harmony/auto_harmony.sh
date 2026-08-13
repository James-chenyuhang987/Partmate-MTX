#!/bin/bash
# 一键: 歌曲 -> 自动和声 MIX
# 用法: ./auto_harmony.sh <song.mp3|flac|wav> [输出目录]
# 参考音色默认取主唱自己 (无版权问题); 要换音色, 第三个参数给 ref.wav
set -e
SONG="$1"
NAME=$(basename "${SONG%.*}")
OUT=$(cd "$(dirname "${2:-.}")" && pwd)/$(basename "${2:-out_$NAME}")
REF="$3"
HDIR="$(cd "$(dirname "$0")" && pwd)"
AUDIO=${AUDIO:-$HOME/miniconda3/envs/audio/bin/python}
SEEDVC=${SEEDVC:-$HOME/miniconda3/envs/seedvc/bin/python}
mkdir -p "$OUT"

echo "[t=${SECONDS}s] == 1/6 人声分离 (SEP=${SEP:-mvsep}) =="
if [ ! -f "$OUT/demucs/htdemucs/$NAME/vocals.wav" ]; then
  if [ "${SEP:-mvsep}" = "mvsep" ]; then
    # 云分离失败 (断网/配额) 自动回落本地 demucs
    $AUDIO "$HDIR/mvsep_separate.py" "$SONG" "$OUT/demucs/htdemucs/$NAME" || \
      $AUDIO -m demucs --two-stems=vocals -o "$OUT/demucs" "$SONG"
  else
    $AUDIO -m demucs --two-stems=vocals -o "$OUT/demucs" "$SONG"
  fi
fi
VOC="$OUT/demucs/htdemucs/$NAME/vocals.wav"
INST="$OUT/demucs/htdemucs/$NAME/no_vocals.wav"

echo "[t=${SECONDS}s] == 2/6 段落检测 =="
$AUDIO "$HDIR/make_sections.py" "$INST" "$OUT/sections.json"

echo "[t=${SECONDS}s] == 2.5/6 和弦检测 =="
$AUDIO "$HDIR/make_chords.py" "$INST" "$OUT/chords.json"

if [ "${STAGE:-all}" = "produce" ]; then
  echo "[t=${SECONDS}s] == produce: 跳过分析阶段 (复用缓存) =="
else
echo "[t=${SECONDS}s] == 3/6 编排+渲染 (RULES=${RULES:-local}) =="
if [ "${RULES:-local}" = "modal" ]; then
  DFLAG=""; [ "${DIRECTOR:-rules}" = "llm" ] && DFLAG="--director"
  $AUDIO "$HDIR/rules_cloud.py" "$VOC" "$OUT/rules" $DFLAG
else
  $AUDIO "$HDIR/harmony_poc.py" "$VOC" --preset down --sections "$OUT/sections.json" \
    --chords "$OUT/chords.json" --notes-cache "$OUT/notes_cache.json" \
    --humanize --renderer stretch --instrumental "$INST" -o "$OUT/rules"
fi

fi

if [ "${STAGE:-all}" = "analyze" ]; then
  echo "[t=${SECONDS}s] == 分析完成, 等待导演指令 =="
  exit 0
fi

if [ "${STAGE:-all}" = "produce" ] && [ -f "$OUT/directives.json" ]; then
  echo "[t=${SECONDS}s] == 3.6/6 按导演指令重排 =="
  if [ "${RULES:-local}" = "modal" ]; then
    $AUDIO "$HDIR/rules_cloud.py" "$VOC" "$OUT/rules" --directives "$OUT/directives.json"
  else
    $AUDIO "$HDIR/harmony_poc.py" "$VOC" --preset down --sections "$OUT/sections.json" \
      --chords "$OUT/chords.json" --directives "$OUT/directives.json" \
      --notes-cache "$OUT/notes_cache.json" \
      --humanize --renderer stretch --instrumental "$INST" -o "$OUT/rules"
  fi
fi

if [ "${DIRECTOR:-rules}" = "llm" ]; then
  echo "[t=${SECONDS}s] == 3.5/6 LLM 编排导演 =="
  if [ "${RULES:-local}" = "modal" ]; then
    : # RULES=modal 时导演已在容器内完成 (见步骤3), 此处无事
  else
    $AUDIO "$HDIR/llm_director.py" "$OUT" "$OUT/directives.json"
    $AUDIO "$HDIR/harmony_poc.py" "$VOC" --preset down --sections "$OUT/sections.json" \
      --chords "$OUT/chords.json" --directives "$OUT/directives.json" \
      --notes-cache "$OUT/notes_cache.json" \
      --humanize --renderer stretch --instrumental "$INST" -o "$OUT/rules"
  fi
fi

echo "[t=${SECONDS}s] == 4/6 参考音色 =="
if [ -z "$REF" ]; then
  REF="$OUT/ref_self.wav"
  [ -f "$REF" ] || $AUDIO - "$VOC" "$REF" <<'EOF'
import sys, librosa, numpy as np, soundfile as sf
y, sr = librosa.load(sys.argv[1], sr=44100, mono=True)
rms = librosa.feature.rms(y=y, frame_length=4096, hop_length=sr)[0]
w = 20
# 软参考: 中等能量的稳定演唱段, 不选最响的嘶吼段 (SVC 会学参考的用力程度)
lo, hi = np.percentile(rms[rms > 0.01], [35, 60])
best, score = 0, 1e9
for i in range(len(rms) - w):
    win = rms[i:i+w]
    if (win > 0.01).mean() < 0.8: continue
    med = np.median(win)
    if not (lo <= med <= hi): continue
    s_ = np.std(win) / med
    if s_ < score: score, best = s_, i
sf.write(sys.argv[2], y[best*sr:(best+w)*sr], sr)
EOF
fi

echo "[t=${SECONDS}s] == 5/6 SVC 换声 (SVC=${SVC:-local}) =="
mkdir -p "$OUT/svc"
if [ "${SVC:-local}" = "modal" ]; then
  # 只转有声段 + 两轨并行: 时间和 Modal 费用都省一半以上
  for stem in RAW_H1_3rd_below RAW_H2_6th_below; do
    $AUDIO "$HDIR/svc_compact.py" "$OUT/rules/$stem.wav" "$REF" \
      "$OUT/svc/vc_${stem}_ref_self_1.0_30_0.7.wav" &
  done
  wait
elif [ "${SVC:-local}" = "skip" ]; then
  # 无 SVC 档: 直接用规则渲染结果 (质量降一档, 但零 GPU)
  cp "$OUT/rules/RAW_H1_3rd_below.wav" "$OUT/svc/vc_RAW_H1_3rd_below_ref_self_1.0_30_0.7.wav"
  cp "$OUT/rules/RAW_H2_6th_below.wav" "$OUT/svc/vc_RAW_H2_6th_below_ref_self_1.0_30_0.7.wav"
else
  cd "$HDIR/seed-vc"
  for stem in RAW_H1_3rd_below RAW_H2_6th_below; do
    $SEEDVC inference.py --source "$OUT/rules/$stem.wav" --target "$REF" \
      --output "$OUT/svc" --diffusion-steps 30 --f0-condition True --auto-f0-adjust False
  done
  cd - >/dev/null
fi

echo "[t=${SECONDS}s] == 6/6 混音 =="
cd "$HDIR"
ECHO=""
[ -f "$OUT/rules/RAW_ECHO.wav" ] && ECHO="$OUT/rules/RAW_ECHO.wav"
$AUDIO remix.py "$VOC" "$OUT/final" \
  "$OUT/svc/"vc_RAW_H1*.wav "$OUT/svc/"vc_RAW_H2*.wav "$OUT/rules/RAW_H3_double.wav" $ECHO \
  --masks "$OUT/rules/RAW_H1_3rd_below.wav" "$OUT/rules/RAW_H2_6th_below.wav" \
          "$OUT/rules/RAW_H3_double.wav" $ECHO \
  $( [ -f "$OUT/directives.json" ] && echo --directives "$OUT/directives.json" ) \
  --bed "$SONG"
ffmpeg -v quiet -y -i "$OUT/final/MIX.wav" -b:a 192k "$OUT/final/MIX.mp3"
ffmpeg -v quiet -y -i "$OUT/final/BGV_bus.wav" -b:a 192k "$OUT/final/BGV.mp3"
echo "完成: $OUT/final/MIX.mp3"
