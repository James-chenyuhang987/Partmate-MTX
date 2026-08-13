#!/usr/bin/env python3
"""把 (whisper 词级时间戳 + 我们的和声 plan) 拼成 DiffSinger .ds 输入。
用法: make_ds.py chorus_words.json plan.json 声部名 时间偏移 out.ds [字典.txt]
原型版: 人工可检查的最小实现, 词跨多个和声音符时用 slur 延音。
"""
import json, sys
import numpy as np

MIDI_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']

def midi_name(m):
    return f"{MIDI_NAMES[int(m)%12]}{int(m)//12-1}"

def pinyin_of(ch):
    from pypinyin import lazy_pinyin
    return lazy_pinyin(ch)[0]

def load_dict(path):
    d = {}
    for line in open(path):
        k, v = line.strip().split('\t')
        d[k] = v.split()
    return d


def main():
    words_f, plan_f, voice, offset, out_f = sys.argv[1:6]
    dic = load_dict(sys.argv[6]) if len(sys.argv) > 6 else None
    offset = float(offset)
    words = json.load(open(words_f))
    plan = json.load(open(plan_f))
    vnotes = next(v for v in plan if v['name'] == voice)['notes']
    SR = 44100
    # 和声音符换算到片段时间轴
    hn = [{'s': n['start']/SR - offset, 'e': n['end']/SR - offset,
           'midi': n['lead_midi'] + n['semitones']} for n in vnotes
          if n['end']/SR - offset > 0 and n['start']/SR - offset < 60]

    text, ph_num, notes, ndur, nslur, ph_seq = [], [], [], [], [], []

    def fold(m, hi=61):   # 声库音域上限外的音折八度 (Carl 训练域 42-61)
        while m > hi: m -= 12
        while m < 40: m += 12
        return m

    prev_end = 0.0
    for w in words:
        cover = [h for h in hn if h['s'] < w['e'] and h['e'] > w['s']]
        if not cover:
            continue   # 和声在这个词上休止
        gap = w['s'] - prev_end
        if gap > 0.05:   # 间隙 -> SP (休止)
            text.append('SP'); ph_num.append(1); ph_seq.append('SP')
            notes.append('rest'); ndur.append(round(gap, 4)); nslur.append(0)
        for ch in w['w']:
            pass
        # 每个字平分词时长; 词内多和声音符 -> 第一个字吃第一个音, 其余 slur
        chars = list(w['w'])
        cdur = (w['e'] - w['s']) / len(chars)
        for ci, ch in enumerate(chars):
            cs, ce = w['s'] + ci*cdur, w['s'] + (ci+1)*cdur
            cc = [h for h in cover if h['s'] < ce and h['e'] > cs] or cover[:1]
            py = pinyin_of(ch)
            phs = dic.get(py, [py]) if dic else ([py] if py[0] in 'aoeiuv' else [py[0], py[1:]])
            text.append(ch); ph_num.append(len(phs)); ph_seq.extend(phs)
            # 时长 = 连续时间轴按字格切分 (交集算法会把字压碎, 听着像断气)
            if len(cc) == 1:
                notes.append(midi_name(fold(cc[0]['midi'])))
                ndur.append(round(cdur, 4)); nslur.append(0)
            else:
                bounds = [cs] + [min(ce, max(cs, h['s'])) for h in cc[1:]] + [ce]
                first = True
                for k, h in enumerate(cc):
                    d = bounds[k+1] - bounds[k]
                    if d < 0.03 and not first:
                        ndur[-1] = round(ndur[-1] + d, 4); continue
                    notes.append(midi_name(fold(h['midi'])))
                    ndur.append(round(d, 4)); nslur.append(0 if first else 1)
                    if not first:
                        text.append(None)
                    first = False
        prev_end = w['e']

    # slur 音不占 text/ph_num; 上面用 None 占位, 现在剔除
    text = [t for t in text if t is not None]

    ds = [{
        'offset': float(words[0]['s']),
        'text': ' '.join(text),
        'ph_seq': ' '.join(ph_seq),
        'ph_num': ' '.join(str(p) for p in ph_num),
        'note_seq': ' '.join(notes),
        'note_dur': ' '.join(str(d) for d in ndur),
        'note_slur': ' '.join(str(s) for s in nslur),
    }]
    json.dump(ds, open(out_f, 'w'), ensure_ascii=False, indent=1)
    print(f"[ds] {len(text)} 字 {len(notes)} 音 -> {out_f}")

if __name__ == '__main__':
    main()
