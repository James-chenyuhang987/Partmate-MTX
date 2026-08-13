#!/usr/bin/env python3
"""
harmony_poc — Level 0 / 1 / 2 自动和声 pipeline

设计原则:
  1. 每一级都产生能听的 WAV
  2. Planner (编排层) 和 Renderer (渲染层) 严格分离 —— 以后换 SVC 只换 renderer
  3. BGV 处理链从 Level 0 就在,不听裸干声
  4. 支持 --plan 外部注入编排 (oracle 诊断用)

用法:
  python3 harmony_poc.py lead.wav --key F#m --preset rich -o out/
  python3 harmony_poc.py lead.wav --key F#m --plan oracle_plan.json -o out/oracle/
  python3 harmony_poc.py lead.wav --key C --preset full --instrumental inst.wav --humanize
"""

import argparse, json, os, sys
import numpy as np
import soundfile as sf
import librosa
from scipy import signal as sps
import python_stretch as pstretch

SR = 44100

# ----------------------------------------------------------------------------
# 乐理基础
# ----------------------------------------------------------------------------

PC_NAMES = {'C':0,'C#':1,'DB':1,'D':2,'D#':3,'EB':3,'E':4,'F':5,'F#':6,'GB':6,
            'G':7,'G#':8,'AB':8,'A':9,'A#':10,'BB':10,'B':11}

MAJOR = [0,2,4,5,7,9,11]
MINOR = [0,2,3,5,7,8,10]          # natural minor
MINOR_HARM = [0,2,3,5,7,8,11]

def parse_key(s):
    """'F#m' / 'Cmaj' / 'A minor' -> (tonic_pc, scale_intervals, label)"""
    s = s.strip().replace(' ', '')
    low = s.lower()
    is_minor = low.endswith('m') or 'min' in low
    body = s
    for suf in ('minor','major','maj','min','m','M'):
        if body.lower().endswith(suf.lower()) and len(body) > len(suf):
            body = body[:-len(suf)]; break
    pc = PC_NAMES.get(body.upper())
    if pc is None:
        raise SystemExit(f"无法解析调性: {s}  (例: F#m / Cmaj / Am)")
    return pc, (MINOR if is_minor else MAJOR), f"{body}{'m' if is_minor else ''}"


def scale_notes(tonic_pc, intervals, lo=24, hi=96):
    """生成调内所有 MIDI 音,升序"""
    pcs = {(tonic_pc + i) % 12 for i in intervals}
    return np.array([m for m in range(lo, hi + 1) if m % 12 in pcs])


CHORD_QUALITY = {
    '':      [0,4,7],   'maj':  [0,4,7],   'M':   [0,4,7],
    'm':     [0,3,7],   'min':  [0,3,7],
    '7':     [0,4,7,10],'maj7': [0,4,7,11],'m7':  [0,3,7,10],
    'dim':   [0,3,6],   'aug':  [0,4,8],   'sus4':[0,5,7], 'sus2':[0,2,7],
}

def parse_chord(sym):
    """'F#m7' -> set of pitch classes"""
    sym = sym.strip()
    if not sym or sym in ('-', 'N'):
        return None
    root = sym[0].upper()
    i = 1
    if i < len(sym) and sym[i] in ('#','b'):
        root += sym[i].replace('b','B'); i += 1
    pc = PC_NAMES.get(root.upper())
    if pc is None: return None
    q = sym[i:]
    ivs = CHORD_QUALITY.get(q, CHORD_QUALITY.get(q.lower(), [0,4,7]))
    return {(pc + iv) % 12 for iv in ivs}


# ----------------------------------------------------------------------------
# 分析层: 音频 -> 音符
# ----------------------------------------------------------------------------

def _pyin_chunk(args):
    y_c, sr, fmin, fmax, hop = args
    import librosa as _lr
    f0, v, _ = _lr.pyin(y_c, sr=sr, fmin=_lr.note_to_hz(fmin), fmax=_lr.note_to_hz(fmax),
                        frame_length=2048, hop_length=hop, fill_na=np.nan)
    return f0, v


def analyze_lead(y, sr, min_note_ms=90, fmin='C2', fmax='C6'):
    """
    pyin 提取 F0 -> 音符分段 (分块多进程, 块边界带 1s 重叠避免切断音符)
    返回 (notes, f0_midi, voiced, hop, times)
    notes: [{'start_s','end_s','start','end','midi'}]  start/end 是采样点
    """
    hop = 256
    from multiprocessing import Pool, cpu_count
    n_chunks = min(max(1, cpu_count()), max(1, int(len(y) / sr / 30)))
    if n_chunks > 1:
        pad = sr  # 1s 重叠
        bounds = [int(len(y) * k / n_chunks) for k in range(n_chunks + 1)]
        jobs = [(y[max(0, a - pad):min(len(y), b + pad)], sr, fmin, fmax, hop)
                for a, b in zip(bounds[:-1], bounds[1:])]
        with Pool(n_chunks) as pool:
            parts = pool.map(_pyin_chunk, jobs)
        n_frames = 1 + len(y) // hop
        f0 = np.full(n_frames, np.nan); voiced = np.zeros(n_frames, bool)
        for (a, b), (f0_c, v_c) in zip(zip(bounds[:-1], bounds[1:]), parts):
            off = max(0, a - pad)
            fa, fb = a // hop, min(b // hop, n_frames)
            ca = fa - off // hop
            seg = f0_c[ca:ca + (fb - fa)]
            f0[fa:fa + len(seg)] = seg
            vseg = v_c[ca:ca + (fb - fa)]
            voiced[fa:fa + len(vseg)] = vseg
    else:
        f0, voiced, vprob = librosa.pyin(
            y, sr=sr, fmin=librosa.note_to_hz(fmin), fmax=librosa.note_to_hz(fmax),
            frame_length=2048, hop_length=hop, fill_na=np.nan)
    times = librosa.frames_to_time(np.arange(len(f0)), sr=sr, hop_length=hop)
    midi = np.full(len(f0), np.nan)
    ok = ~np.isnan(f0)
    midi[ok] = librosa.hz_to_midi(f0[ok])

    # 中值滤波去掉八度跳变和抖动 (Level 0 最大的噪声源就是这个)
    m = midi.copy()
    valid = ~np.isnan(m)
    if valid.sum() > 5:
        filled = np.copy(m)
        filled[~valid] = np.interp(np.flatnonzero(~valid), np.flatnonzero(valid), m[valid])
        filled = sps.medfilt(filled, kernel_size=9)
        m[valid] = filled[valid]

    rounded = np.where(np.isnan(m), np.nan, np.round(m))
    notes, cur = [], None
    min_frames = max(1, int((min_note_ms / 1000.0) * sr / hop))
    for i, (r, v) in enumerate(zip(rounded, voiced)):
        active = v and not np.isnan(r)
        if active and cur is not None and r == cur['midi']:
            cur['end_f'] = i
        else:
            if cur is not None and (cur['end_f'] - cur['start_f']) >= min_frames:
                notes.append(cur)
            cur = {'midi': int(r), 'start_f': i, 'end_f': i} if active else None
    if cur is not None and (cur['end_f'] - cur['start_f']) >= min_frames:
        notes.append(cur)

    # 八度纠错: 离全曲中位 >9 半音的音符按八度折回 (pyin 偶发八度错误, 女声尤甚)
    if len(notes) > 10:
        med = float(np.median([n['midi'] for n in notes]))
        for n in notes:
            while n['midi'] < med - 9:  n['midi'] += 12
            while n['midi'] > med + 12: n['midi'] -= 12

    for n in notes:
        n['start_s'] = float(times[n['start_f']])
        n['end_s']   = float(times[min(n['end_f'] + 1, len(times) - 1)])
        n['start']   = int(n['start_s'] * sr)
        n['end']     = int(n['end_s'] * sr)
        n['dur_s']   = n['end_s'] - n['start_s']
    return notes, m, voiced, hop, times


def detect_key(notes):
    """Krumhansl-Schmuckler: 音符时长加权 pitch-class 直方图 vs 24 个大小调模板"""
    KK_MAJ = np.array([6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88])
    KK_MIN = np.array([6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17])
    hist = np.zeros(12)
    for n in notes:
        hist[n['midi'] % 12] += n['dur_s']
    names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
    best = max(
        ((np.corrcoef(np.roll(prof, t), hist)[0,1], f"{names[t]}{suf}")
         for prof, suf in ((KK_MAJ,''),(KK_MIN,'m')) for t in range(12)),
        key=lambda x: x[0])
    return best[1], best[0]


# ----------------------------------------------------------------------------
# 编排层 (Harmony Planner)
# ----------------------------------------------------------------------------

# Level 1 预设: 每个声部 = (调内度数偏移, 名称)
# 每声部: (调内度数, 名称, style)
# style: 'full'=整句跟唱  'tails'=只接句尾和长音 (主唱独白、和声接尾)
PRESETS = {
    'simple': [(+2, 'H1_3rd_above', 'full')],
    'rich':   [(+2, 'H1_3rd_above', 'full'), (-2, 'H2_3rd_below', 'tails')],
    'full':   [(+2, 'H1_3rd_above', 'full'), (-2, 'H2_3rd_below', 'tails'),
               (-5, 'H3_6th_below', 'full')],
    # 全下方声部: 向上变调会把原唱的"用力感"搬到高音上, 听起来像嘶吼; 往下没有这个问题
    # deg=0 是微失谐 doubling (+20 cents), 加厚不加音
    'down':   [(-2, 'H1_3rd_below', 'full'), (-5, 'H2_6th_below', 'tails'),
               (0, 'H3_double', 'full')],
}

# Level 2: 段落 -> 允许的声部数 + 进入规则
SECTION_RULES = {
    'intro':   {'voices': 0, 'entry': 'none'},
    'verse':   {'voices': 0, 'entry': 'none'},        # 主歌不唱 —— 这是关键规则
    'verse2':  {'voices': 1, 'entry': 'phrase_end'},
    'pre':     {'voices': 1, 'entry': 'phrase_end'},
    'chorus1': {'voices': 1, 'entry': 'phrase_end'},   # 第一段副歌轻着来, 和声随歌递进
    'chorus':  {'voices': 2, 'entry': 'all'},
    'hook':    {'voices': 3, 'entry': 'all'},
    'final':   {'voices': 3, 'entry': 'all'},
    'bridge':  {'voices': 1, 'entry': 'sustained'},
    'outro':   {'voices': 2, 'entry': 'sustained'},
}

def section_at(t, sections):
    if not sections: return None
    for s in sections:
        if s['start'] <= t < s['end']:
            return s
    return None


def plan_harmony(notes, key_str, preset='rich', chords=None, sections=None,
                 directives=None, max_up=7, max_down=9, sustained_ms=350, phrase_gap_ms=250):
    """
    notes -> 每个声部的 [{start,end,semitones}]
    纯规则,无模型。这一层以后会被 learned planner 替换,接口不变。
    """
    tonic, ivs, label = parse_key(key_str)
    sc = scale_notes(tonic, ivs)
    voices_def = PRESETS[preset]

    # 乐句检测: 音符之间间隔 > phrase_gap_ms 视为断句
    phrase_end_idx = set()
    for i, n in enumerate(notes):
        gap_after = (notes[i+1]['start_s'] - n['end_s']) if i + 1 < len(notes) else 999
        if gap_after * 1000 >= phrase_gap_ms:
            phrase_end_idx.add(i)
            if i - 1 >= 0: phrase_end_idx.add(i - 1)   # 句尾两个音

    def degree_shift(midi, deg):
        idx = int(np.argmin(np.abs(sc - midi)))
        j = int(np.clip(idx + deg, 0, len(sc) - 1))
        return int(sc[j]) - int(midi)

    # 逐乐句选音程: 音程恒定是"单调"的主要来源。每个乐句按主唱音区
    # 在候选音程里选一个让和声落在全曲中位附近的 —— 主唱高时在下面托, 低时翻上去
    song_med = float(np.median([n['midi'] for n in notes])) if notes else 60
    DEG_OPTIONS = {-2: [-2, +2], -5: [-5, -2, +2]}   # 名义度数 -> 候选

    phrase_id = np.zeros(len(notes), int)
    for i in range(1, len(notes)):
        gap = notes[i]['start_s'] - notes[i-1]['end_s']
        phrase_id[i] = phrase_id[i-1] + (gap * 1000 >= phrase_gap_ms)
    ph_members = {}
    for i, pid in enumerate(phrase_id):
        ph_members.setdefault(int(pid), []).append(i)

    deg_cache, last_deg = {}, {}

    def pick_deg(nominal, pid, direction=None):
        opts = DEG_OPTIONS.get(nominal)
        if not opts:
            return nominal
        if direction == 'below':
            opts = [d for d in opts if d < 0] or opts
        elif direction == 'above':
            opts = [d for d in opts if d > 0] or opts
        if (nominal, pid, direction) in deg_cache:
            return deg_cache[(nominal, pid, direction)]
        ph_notes = [n for k, n in enumerate(notes) if phrase_id[k] == pid]
        med = float(np.median([n['midi'] for n in ph_notes]))
        # 目标: 和声中位贴近 song_med - 2 (略低于主唱的舒适带)
        dist = lambda d: abs(med + degree_shift(med, d) - (song_med - 2))
        best = min(opts, key=dist)
        prev = last_deg.get(nominal)
        # 滞回: 换方向的收益不到 3 半音就沿用上一乐句的, 音色/音区不来回跳
        if prev is not None and prev in opts and dist(prev) - dist(best) < 3:
            best = prev
        deg_cache[(nominal, pid, direction)] = best
        last_deg[nominal] = best
        return best

    def snap_to_chord(target_midi, chord_pcs, direction):
        if not chord_pcs or (target_midi % 12) in chord_pcs:
            return target_midi
        for step in (1, 2, 3):
            for d in ((direction, -direction) if direction else (1, -1)):
                idx = int(np.argmin(np.abs(sc - target_midi)))
                j = int(np.clip(idx + d * step, 0, len(sc) - 1))
                if int(sc[j]) % 12 in chord_pcs:
                    return int(sc[j])
        return target_midi

    plans = [[] for _ in voices_def]
    for i, n in enumerate(notes):
        dv = None
        if directives is not None:
            dv = next((d for d in directives if d['start'] <= n['start_s'] < d['end']), None)
            if dv is None or dv['voices'] == 0:
                continue   # 导演没让唱的地方不唱
            n_allowed = min(dv['voices'], len(voices_def))
        else:
            sec = section_at(n['start_s'], sections)
            rule = SECTION_RULES.get(sec['name'], SECTION_RULES['chorus']) if sec else None
            n_allowed = len(voices_def) if rule is None else min(rule['voices'], len(voices_def))
            if n_allowed == 0:
                continue
            if rule:
                e = rule['entry']
                if e == 'none':
                    continue
                if e == 'phrase_end' and i not in phrase_end_idx:
                    continue
                if e == 'sustained' and n['dur_s'] * 1000 < sustained_ms:
                    continue

        ch = None
        if chords:
            c = section_at(n['start_s'], chords)
            ch = c['pcs'] if c else None

        for vi, (deg, vname, style) in enumerate(voices_def):
            direction = None
            if dv is not None:
                if deg == 0:   # doubling 声部由导演的 double 开关控制
                    if not dv.get('double'):
                        continue
                else:
                    style = dv['h1_style'] if vi == 0 else dv['h2_style']
                    if style == 'off':
                        continue
                    direction = dv.get('direction')
                    if direction == 'mixed':
                        direction = None
                if vi >= n_allowed and deg != 0:
                    continue
            elif vi >= n_allowed:
                continue
            note_gain = 1.0
            if style == 'tails':
                mem = ph_members[int(phrase_id[i])]
                frac = mem.index(i) / max(1, len(mem) - 1)
                if frac < 0.35 and i not in phrase_end_idx \
                   and n['dur_s'] * 1000 < sustained_ms:
                    continue   # 句子前 1/3 不进
                # 句中渐入: 音量沿句子爬坡, 句尾全量 (解决点缀声部的唐突感)
                note_gain = round(min(1.0, 0.25 + 0.75 * max(0.0, (frac - 0.35) / 0.5)), 2)
                if i in phrase_end_idx:
                    note_gain = 1.0
            if deg == 0:
                off = 0.2   # doubling: 固定 +20 cents 失谐, 否则和 lead 完全同相
            else:
                deg_here = pick_deg(deg, phrase_id[i], direction)
                off = degree_shift(n['midi'], deg_here)
                tgt = snap_to_chord(n['midi'] + off, ch, 1 if deg_here > 0 else -1)
                off = tgt - n['midi']
                # 音域收敛: 超出范围就转位,不做极端八度移调
                while off > max_up:   off -= 12
                while off < -max_down: off += 12
                off = int(off)
                if abs(off) < 3:   # 贴着 lead 的二度: 先找更远一档的替代音程, 句中休止=抠洞
                    for extra in (1, 2):
                        d2 = deg_here + (extra if deg_here > 0 else -extra)
                        o2 = degree_shift(n['midi'], d2)
                        t2 = snap_to_chord(n['midi'] + o2, ch, 1 if d2 > 0 else -1)
                        o2 = t2 - n['midi']
                        while o2 > max_up:    o2 -= 12
                        while o2 < -max_down: o2 += 12
                        if abs(o2) >= 3:
                            off = int(o2); break
                    else:
                        continue
            plans[vi].append({'start': n['start'], 'end': n['end'],
                              'semitones': off, 'lead_midi': n['midi'],
                              'g': note_gain if style == 'tails' else 1.0,
                              't': round(n['start_s'], 3)})
    return [{'name': voices_def[i][1], 'notes': plans[i]} for i in range(len(voices_def))]


# ----------------------------------------------------------------------------
# 渲染层 (Renderer V1 = pitch shift)
# 以后换成 SVC 时,只替换这一节,planner 一行不用改
# ----------------------------------------------------------------------------

def shift_full(y, sr, semitones, tonality_hz=8000.0):
    """整轨定量移调 (signalsmith-stretch, 带 formant 保护)"""
    st = pstretch.Signalsmith.Stretch()
    st.preset(1, sr)
    st.setTransposeSemitones(float(semitones), tonality_hz / sr)
    lat = int(st.outputLatency()) + int(st.inputLatency())
    buf = np.concatenate([y.astype(np.float32), np.zeros(lat + 1024, np.float32)])
    out = st.process(buf.reshape(1, -1))[0]
    out = out[lat:lat + len(y)]
    if len(out) < len(y):
        out = np.pad(out, (0, len(y) - len(out)))
    return out


def merge_phrases(plan_notes, sr, gap_ms=650, pre_ms=280, post_ms=160):
    """
    把音符按间隔合并成乐句。gate 以乐句为单位而不是音符——音符之间的辅音/字头
    落在音符间隙里,按音符 gate 会把它们全部切掉,出来的东西不像人话。
    """
    phrases, cur = [], None
    gap = int(sr * gap_ms / 1000)
    for n in sorted(plan_notes, key=lambda x: x['start']):
        if cur and n['start'] - cur['end'] < gap:
            cur['notes'].append(n); cur['end'] = max(cur['end'], n['end'])
        else:
            if cur: phrases.append(cur)
            cur = {'start': n['start'], 'end': n['end'], 'notes': [n]}
    if cur: phrases.append(cur)
    for p in phrases:
        p['start'] = max(0, p['start'] - int(sr * pre_ms / 1000))   # 保住字头辅音
        p['end']   = p['end'] + int(sr * post_ms / 1000)            # 保住尾音
    return phrases


def note_bounds(ph):
    """乐句内的段界 = 相邻音符中点,首尾 = 乐句边界"""
    ns = ph['notes']
    return [ph['start']] + [(ns[i]['end'] + ns[i+1]['start']) // 2
                            for i in range(len(ns) - 1)] + [ph['end']]


def _shift_job(a):
    y, sr, o = a
    return o, shift_full(y, sr, o)


def render_voice(y, sr, plan_notes, fade_ms=12, xfade_ms=30, humanize=False, rng=None):
    """
    "移调库 + 乐句拼接": 对每个用到的半音数整轨渲染一次;以乐句为 gate 单位,
    句内相邻音符在中点处 crossfade 不同的移调轨——辅音不丢,段内相位连续。
    """
    out = np.zeros(len(y), np.float32)
    if not plan_notes:
        return out
    offsets = sorted({n['semitones'] for n in plan_notes})
    # 每个半音数一条独立整轨 -> 进程池并行 (串行时是最大单块耗时, 且只吃 1 核)
    from multiprocessing import Pool, cpu_count
    jobs = [(y, sr, o) for o in offsets if o != 0]
    bank = {0: y.astype(np.float32)} if 0 in offsets else {}
    if len(jobs) > 1:
        with Pool(min(len(jobs), max(1, cpu_count() - 1))) as pool:
            bank.update(dict(pool.map(_shift_job, jobs)))
    elif jobs:
        bank[jobs[0][2]] = shift_full(y, sr, jobs[0][2])

    xf = int(sr * xfade_ms / 1000)
    for ph in merge_phrases(plan_notes, sr):
        s0, e0 = ph['start'], ph['end']
        if humanize and rng is not None:
            s0 += int(abs(rng.normal(0.012, 0.006)) * sr)   # 入场偏迟: 跟着主唱, 不抢先
            e0 += int(rng.normal(-0.02, 0.015) * sr)
        s0 = max(0, s0); e0 = min(len(y), e0)
        if e0 - s0 < int(0.1 * sr):
            continue
        bounds = [max(s0, min(e0, b)) for b in note_bounds(ph)]
        bounds[0], bounds[-1] = s0, e0
        rel = min(int(sr * 0.07), (e0 - s0) // 2)   # 收尾 70ms 自然松开
        buf = np.zeros(e0 - s0, np.float32)
        ns = ph['notes']
        for i, n in enumerate(ns):
            a2 = max(s0, bounds[i] - xf // 2)
            b2 = min(e0, bounds[i + 1] + xf // 2)
            if b2 - a2 < 4:
                continue
            seg = bank[n['semitones']][a2:b2].copy() * float(n.get('g', 1.0))
            w = np.ones(len(seg), np.float32)
            ramp = max(2, min(xf, len(seg) // 2))
            if i > 0:           w[:ramp] *= np.linspace(0, 1, ramp)
            if i < len(ns) - 1: w[-ramp:] *= np.linspace(1, 0, ramp)
            buf[a2 - s0:b2 - s0] += seg * w
        # 入场 swell: 等功率上升, 覆盖换气段; 短乐句 (tails 点缀) 用更长的渐入
        short = (e0 - s0) < 1.5 * sr
        fin = min(int((0.22 if short else 0.12) * sr), len(buf) // 2)
        rel2 = min(int(0.12 * sr), len(buf) // 2)
        w = np.ones(len(buf), np.float32)
        w[:fin] = np.sin(np.linspace(0, np.pi / 2, fin)) ** 2
        w[-rel2:] = np.cos(np.linspace(0, np.pi / 2, rel2)) ** 2
        gain = float(10 ** (rng.normal(0, 1.0) / 20)) if (humanize and rng is not None) else 1.0
        out[s0:e0] += buf * w * gain
    return out


# ----------------------------------------------------------------------------
# 渲染层 Renderer V1.5 = WORLD vocoder (pyworld)
# 分析-重合成: 没有时域拉伸的相位 artifact; 每个声部不同 formant → 像不同的人
# ----------------------------------------------------------------------------

def render_voice_world(y, sr, plan_notes, formant_ratio=1.0, fade_ms=12,
                       humanize=False, rng=None, _cache={}):
    """
    WORLD 三分解一次 (F0/包络/非周期), 按 plan 逐帧改 F0, 整轨重合成一次,
    再按音符段做 gate。formant_ratio: 频谱包络频率轴缩放, ≠1 时音色变化。
    """
    import pyworld as pw
    out = np.zeros(len(y), np.float32)
    if not plan_notes:
        return out
    if id(y) not in _cache:   # ponytail: 全曲 WORLD 分析只做一次, 三个声部共享
        y64 = y.astype(np.float64)
        f0, t = pw.dio(y64, sr, f0_floor=65, f0_ceil=1047)
        f0 = pw.stonemask(y64, f0, t, sr)
        sp = pw.cheaptrick(y64, f0, t, sr)
        ap = pw.d4c(y64, f0, t, sr)
        _cache[id(y)] = (f0, t, sp, ap)
    f0, t, sp, ap = _cache[id(y)]

    frame_s = t[1] - t[0]
    phrases = merge_phrases(plan_notes, sr)
    f0_new = f0.copy()
    for ph in phrases:
        bounds = note_bounds(ph)
        for i, n in enumerate(ph['notes']):
            a = int(bounds[i] / sr / frame_s); b = int(bounds[i + 1] / sr / frame_s) + 1
            ratio = 2 ** (n['semitones'] / 12)
            if humanize and rng is not None:
                ratio *= 2 ** (rng.normal(0, 0.07) / 12)   # 逐音符 pitch drift ±7 cents
            f0_new[a:b] = f0[a:b] * ratio

    if formant_ratio != 1.0:
        freqs = np.arange(sp.shape[1])
        sp_v = np.array([np.interp(freqs / formant_ratio, freqs, row) for row in sp])
    else:
        sp_v = sp
    synth = pw.synthesize(f0_new, np.ascontiguousarray(sp_v),
                          np.ascontiguousarray(ap), sr).astype(np.float32)
    synth = synth[:len(y)] if len(synth) >= len(y) else np.pad(synth, (0, len(y) - len(synth)))

    fade = max(8, int(sr * fade_ms / 1000))
    for ph in phrases:    # gate 以乐句为单位, 辅音不丢
        s, e = ph['start'], ph['end']
        if humanize and rng is not None:
            s += int(rng.normal(0, 0.008) * sr)
            e += int(rng.normal(-0.02, 0.015) * sr)
        s = max(0, s); e = min(len(y), e)
        if e - s < 2 * fade:
            continue
        seg = synth[s:e].copy()
        w = np.ones(len(seg), np.float32)
        w[:fade] = np.linspace(0, 1, fade); w[-fade:] = np.linspace(1, 0, fade)
        if humanize and rng is not None:
            seg *= float(10 ** (rng.normal(0, 1.0) / 20))
        out[s:e] += seg * w
    return out


# ----------------------------------------------------------------------------
# 句尾回声应答 (call-and-response): 乐句结束后空隙够长时, 把句尾复现一次
# ----------------------------------------------------------------------------

def plan_echo(notes, sections, beats=None, directives=None, min_gap_s=1.2, delay_s=0.38):
    """返回 [{'src_start','src_end','place'}], 只在 chorus/final 段做。
    beats (采样点数组) 给了就把回声吸附到下一个拍点 —— 不对拍的回声听起来像抢拍"""
    echoes = []
    for i, n in enumerate(notes):
        gap = (notes[i+1]['start_s'] - n['end_s']) if i + 1 < len(notes) else 999
        if gap < min_gap_s:
            continue
        if directives is not None:
            dv = next((d for d in directives if d['start'] <= n['start_s'] < d['end']), None)
            if dv is None or not dv.get('echo'):
                continue
        else:
            sec = section_at(n['start_s'], sections)
            if sections and (not sec or sec['name'] not in ('chorus', 'final')):
                continue
        # 句尾 = 最后 1-2 个音 (往回找相邻音)
        j = i
        while j > 0 and n['start_s'] - notes[j-1]['end_s'] < 0.18 and i - j < 1:
            j -= 1
        src_s, src_e = notes[j]['start'], n['end']
        dur = src_e - src_s
        if dur < int(0.25 * SR):
            continue
        place = n['end'] + int(delay_s * SR)
        if beats is not None and len(beats):
            nxt = beats[beats >= n['end'] + int(0.12 * SR)]
            if len(nxt):
                place = int(nxt[0])
        if place + dur > n['end'] + gap * SR:   # 回声不能撞到下一句
            continue
        echoes.append({'src_start': src_s, 'src_end': src_e, 'place': place})
    return echoes


def render_echo(y, sr, echoes, semitones=0, gain_db=-6, fade_ms=25):
    """从移调轨里取句尾段, 平移到空隙处"""
    out = np.zeros(len(y), np.float32)
    if not echoes:
        return out
    src = y.astype(np.float32) if semitones == 0 else shift_full(y, sr, semitones)
    fade = int(sr * fade_ms / 1000)
    g = 10 ** (gain_db / 20)
    for e in echoes:
        seg = src[e['src_start']:e['src_end']].copy()
        if len(seg) < 2 * fade:
            continue
        w = np.ones(len(seg), np.float32)
        w[:fade] = np.linspace(0, 1, fade); w[-fade:] = np.linspace(1, 0, fade)
        a = e['place']; b = min(len(y), a + len(seg))
        if a >= len(y):
            continue
        out[a:b] += (seg * w * g)[:b - a]
    return out


# ----------------------------------------------------------------------------
# BGV 处理链  —— 从 Level 0 就必须在,否则你听到的是假信号
# ----------------------------------------------------------------------------

def biquad_peaking(x, sr, f0, gain_db, Q=1.0):
    A = 10 ** (gain_db / 40); w0 = 2 * np.pi * f0 / sr
    al = np.sin(w0) / (2 * Q)
    b = [1 + al * A, -2 * np.cos(w0), 1 - al * A]
    a = [1 + al / A, -2 * np.cos(w0), 1 - al / A]
    return sps.lfilter(np.array(b) / a[0], np.array(a) / a[0], x)


def compress(x, sr, thresh_db=-24, ratio=4.0, atk_ms=18, rel_ms=120, makeup_db=3):
    # atk 18ms: 放过字头瞬态。包络用两段 C 速滤波近似 (原逐样本 Python 循环 288s×4轨要 2 分钟):
    # 快级=attack 平滑, 慢级=release 平滑, 取两者最大 —— 起音快收音慢的标准形状
    env = np.abs(x) + 1e-9
    a_a = np.exp(-1 / (sr * atk_ms / 1000)); a_r = np.exp(-1 / (sr * rel_ms / 1000))
    fast = sps.lfilter([1 - a_a], [1, -a_a], env)
    slow = sps.lfilter([1 - a_r], [1, -a_r], env)
    e = np.maximum(fast, slow)
    edb = 20 * np.log10(e + 1e-9)
    over = np.maximum(0, edb - thresh_db)
    gr = -over * (1 - 1 / ratio)
    return x * (10 ** ((gr + makeup_db) / 20))


def plate_ir(sr, decay=1.5, predelay_ms=28, lp_hz=6000, seed=7):
    rng = np.random.default_rng(seed)
    n = int(sr * decay)
    ir = rng.normal(0, 1, n) * np.exp(-np.linspace(0, 7, n))
    b, a = sps.butter(2, lp_hz / (sr / 2), 'low')
    ir = sps.lfilter(b, a, ir)
    ir = np.concatenate([np.zeros(int(sr * predelay_ms / 1000)), ir])
    return (ir / (np.abs(ir).max() + 1e-9) * 0.35).astype(np.float32)


def bgv_chain(x, sr, hpf=280, dip_hz=4000, dip_db=-1.0, gain_db=-10.0):
    # hpf 280: 下方声部和 lead 在 200-300Hz 堆积发糊; dip 收窄到 -1, 4k 是咬字频段
    b, a = sps.butter(2, hpf / (sr / 2), 'high')
    x = sps.lfilter(b, a, x)
    x = biquad_peaking(x, sr, dip_hz, dip_db, Q=1.2)
    x = compress(x, sr)
    return (x * 10 ** (gain_db / 20)).astype(np.float32)


def pan_stereo(x, pan):
    """pan: -1 左, 0 中, +1 右 (等功率)"""
    th = (pan + 1) * np.pi / 4
    return np.stack([x * np.cos(th), x * np.sin(th)], 1)


# ----------------------------------------------------------------------------
# main
# ----------------------------------------------------------------------------

def load_mono(path, sr=SR):
    y, _sr = librosa.load(path, sr=sr, mono=True)
    return y.astype(np.float32)


def lufs_ish(x):
    """粗略响度 (RMS dBFS) —— PoC 用于三个版本对齐,不是标准 LUFS"""
    m = x if x.ndim == 1 else x.mean(1)
    return 20 * np.log10(np.sqrt(np.mean(m ** 2)) + 1e-9)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('lead')
    p.add_argument('--key', default='auto', help='F#m / Cmaj / Am / auto (默认自动检测)')
    p.add_argument('--preset', default='rich', choices=list(PRESETS))
    p.add_argument('--instrumental', default=None)
    p.add_argument('--sections', default=None, help='JSON: [{"name":"verse","start":0,"end":15}]')
    p.add_argument('--chords',   default=None, help='JSON: [{"sym":"F#m","start":0,"end":2}]')
    p.add_argument('--plan',     default=None, help='外部编排 JSON (oracle 诊断路径)')
    p.add_argument('--directives', default=None, help='LLM 导演编排指令 JSON (llm_director.py 产出)')
    p.add_argument('--notes-cache', default=None, help='音符分析缓存文件 (存在则跳过 pyin)')
    p.add_argument('--humanize', action='store_true')
    p.add_argument('--renderer', default='stretch', choices=['stretch', 'world'],
                   help='stretch=时域变调(V1)  world=WORLD声码器重合成(V1.5, 每声部不同formant)')
    p.add_argument('--dry',      action='store_true', help='跳过 BGV 处理链 (对照用,不推荐日常听)')
    p.add_argument('-o', '--out', default='out')
    args = p.parse_args()

    os.makedirs(args.out, exist_ok=True)
    y = load_mono(args.lead)
    dur = len(y) / SR
    print(f"[lead] {args.lead}  {dur:.1f}s")

    if args.notes_cache and os.path.exists(args.notes_cache):
        c = json.load(open(args.notes_cache))
        notes, voiced = c['notes'], np.array(c['voiced'], bool)
        print(f"[分析] 缓存命中: {len(notes)} 个音符")
    else:
        notes, midi, voiced, hop, times = analyze_lead(y, SR)
        if args.notes_cache:
            json.dump({'notes': notes, 'voiced': [bool(v) for v in voiced]},
                      open(args.notes_cache, 'w'))
    print(f"[分析] 检测到 {len(notes)} 个音符, 浊音占比 {np.mean(voiced):.0%}")
    if len(notes) < 5:
        print("  ⚠ 音符太少 —— 先修转谱,不要往后堆功能 (检查干声质量/音域参数)")

    if args.key == 'auto':
        args.key, conf = detect_key(notes)
        print(f"[调性] 自动检测: {args.key}  (相关性 {conf:.2f})")

    sections = json.load(open(args.sections)) if args.sections else None
    chords = None
    if args.chords:
        chords = [{**c, 'pcs': parse_chord(c['sym'])} for c in json.load(open(args.chords))]

    if args.plan:
        voices = json.load(open(args.plan))
        print(f"[编排] 外部注入 (oracle): {len(voices)} 声部")
    else:
        directives = json.load(open(args.directives))['sections'] if args.directives else None
        voices = plan_harmony(notes, args.key, args.preset, chords, sections, directives)
        print(f"[编排] preset={args.preset} key={args.key} "
              f"sections={'有' if sections else '无'} chords={'有' if chords else '无'}")
        for v in voices:
            covered = sum(n['end'] - n['start'] for n in v['notes']) / len(y)
            print(f"   {v['name']:16s} {len(v['notes']):3d} 音  覆盖率 {covered:.0%}")

    rng = np.random.default_rng(1234)
    bus = np.zeros((len(y), 2), np.float32)
    pans = [-0.6, 0.6, -0.25, 0.25]
    # 句尾回声应答 (独立小声部, 不过 SVC, 直接进 bus)
    beats = None
    beat_src = load_mono(args.instrumental) if args.instrumental else y
    tempo, beat_frames = librosa.beat.beat_track(y=beat_src, sr=SR)
    if len(beat_frames):
        beats = librosa.frames_to_samples(beat_frames)
        print(f"[节拍] {float(np.atleast_1d(tempo)[0]):.0f} BPM, 回声吸附拍点")
    directives_e = json.load(open(args.directives))['sections'] if args.directives else None
    echoes = plan_echo(notes, sections, beats=beats, directives=directives_e)
    if echoes:
        eraw = render_echo(y, SR, echoes)
        sf.write(os.path.join(args.out, 'RAW_ECHO.wav'), eraw, SR)
        print(f"[编排] 句尾回声 {len(echoes)} 处")

    formants = [1.04, 0.965, 1.08, 0.94]   # 每声部不同音色, 避免"同一个人复制三份"
    for i, v in enumerate(voices):
        if args.renderer == 'world':
            raw = render_voice_world(y, SR, v['notes'], formant_ratio=formants[i % len(formants)],
                                     humanize=args.humanize, rng=rng)
        else:
            raw = render_voice(y, SR, v['notes'], humanize=args.humanize, rng=rng)
        proc = raw if args.dry else bgv_chain(raw, SR)
        sf.write(os.path.join(args.out, f"RAW_{v['name']}.wav"), raw, SR)   # SVC 输入用
        sf.write(os.path.join(args.out, f"{v['name']}.wav"), proc, SR)
        bus += pan_stereo(proc, pans[i % len(pans)])

    if not args.dry:
        ir = plate_ir(SR, decay=1.1)
        wet = np.stack([sps.fftconvolve(bus[:, c], ir)[:len(bus)] for c in range(2)], 1)
        bus = bus + 0.16 * wet.astype(np.float32)   # 0.30 太湿, 辅音尾巴全糊

    sf.write(os.path.join(args.out, 'BGV_bus.wav'), bus, SR)

    mix = np.stack([y, y], 1) * 0.9 + bus
    if args.instrumental:
        inst = load_mono(args.instrumental)
        n = min(len(inst), len(mix))
        mix = mix[:n] + np.stack([inst[:n], inst[:n]], 1) * 0.9
    peak = np.abs(mix).max()
    if peak > 0.99:
        mix = mix / peak * 0.99
    sf.write(os.path.join(args.out, 'MIX.wav'), mix, SR)

    json.dump(voices, open(os.path.join(args.out, 'plan.json'), 'w'),
              ensure_ascii=False, indent=1)
    print(f"[输出] {args.out}/  MIX.wav 响度 {lufs_ish(mix):.1f} dBFS(RMS)")
    print("       ⚠ 多个版本对比前,先把 MIX 的响度对齐,否则响的那个必赢")


if __name__ == '__main__':
    main()
