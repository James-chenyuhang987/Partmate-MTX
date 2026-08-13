#!/usr/bin/env python3
"""LLM 编排导演: 把歌曲分析摘要交给 Claude, 产出每段落/乐句的编排指令。
规则层仍是执行乐手 (调内+和弦吸附保底), LLM 只做艺术决策 — 音永远不会错。
用法: llm_director.py 分析目录(含 sections.json/chords.json/rules/plan.json) 输出.json
需要环境变量 ANTHROPIC_API_KEY。失败自动回落: 输出空指令, planner 走默认规则。
"""
import json, os, sys
import numpy as np

SR = 44100

DIRECTIVE_SCHEMA = {
    "type": "object",
    "properties": {
        "sections": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "start": {"type": "number"},
                    "end": {"type": "number"},
                    "voices": {"type": "integer"},          # 0-3 几个声部
                    "h1_style": {"type": "string", "enum": ["full", "tails", "off"]},
                    "h2_style": {"type": "string", "enum": ["full", "tails", "off"]},
                    "direction": {"type": "string", "enum": ["below", "above", "mixed"]},
                    "echo": {"type": "boolean"},             # 句尾回声
                    "double": {"type": "boolean"},           # 微失谐加厚
                    "gain_db": {"type": "number"},           # 相对默认电平的增减 (-6~+3)
                    "why": {"type": "string"},               # 一句话理由 (调试用)
                },
                "required": ["start", "end", "voices", "h1_style", "h2_style",
                              "direction", "echo", "double", "gain_db", "why"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["sections"],
    "additionalProperties": False,
}

SYSTEM = """你是资深流行音乐和声编曲人 (BGV arranger)。给你一首歌的结构分析,
你输出每个段落的和声编排指令。你决定的是"艺术层": 哪里唱、几个声部、什么姿态。
乐理正确性 (调内、和弦吸附) 由下游规则保证, 你不用管具体音高。

编排美学原则:
- 和声要少而准: 出现得克制, 每次出现都有结构理由 (副歌、钩子、情绪顶点)
- 有发展: 第一遍副歌轻, 最后一遍满; 全曲和声总量宁少勿多
- 声部分工: full=整句跟唱(副歌主力), tails=只接句尾和长音(点缀/预副歌)
- direction: 主唱音区高选 below, 低选 above, 大副歌可 mixed
- echo 只在句间空隙大的段落开; double 只给最高潮段
- verse 一般 voices=0 (主唱独白最动人), 除非歌词/能量表明需要陪伴感"""


def build_brief(analysis_dir):
    """从已有分析产物拼歌曲摘要 (纯文本, 给 LLM 读)"""
    d = analysis_dir
    sections = json.load(open(os.path.join(d, 'sections.json')))
    plan = json.load(open(os.path.join(d, 'rules', 'plan.json')))
    notes = plan[0]['notes'] if plan and plan[0]['notes'] else []
    chords = []
    cp = os.path.join(d, 'chords.json')
    if os.path.exists(cp):
        chords = json.load(open(cp))

    lines = ["# 歌曲结构"]
    for s in sections:
        seg_notes = [n for n in notes if s['start'] <= n['start'] / SR < s['end']]
        if seg_notes:
            midis = [n['lead_midi'] for n in seg_notes]
            reg = f"主唱音区 MIDI {min(midis)}-{max(midis)} (中位 {int(np.median(midis))})"
            dens = f"音符密度 {len(seg_notes) / (s['end'] - s['start']):.1f}/s"
        else:
            reg, dens = "无人声", ""
        lines.append(f"- {s['start']:.0f}-{s['end']:.0f}s [{s['name']}] {reg} {dens}")
    if chords:
        syms = [c['sym'] for c in chords[:24]]
        lines.append(f"\n# 和弦进行 (开头): {' '.join(syms)}")
    lyr = os.path.join(d, 'lyrics.txt')
    if os.path.exists(lyr):
        lines.append("\n# 歌词\n" + open(lyr).read()[:2000])
    return "\n".join(lines)


def direct(analysis_dir, out_path):
    import requests
    brief = build_brief(analysis_dir)
    base = os.environ.get('LLM_BASE_URL', 'https://ai.bnds.fun/v1')
    key = os.environ.get('LLM_API_KEY') or open(
        os.path.join(os.path.dirname(os.path.abspath(__file__)), '.llm_key')).read().strip()
    model = os.environ.get('LLM_MODEL', 'gpt-5.4-mini')
    try:
        r = requests.post(f"{base}/chat/completions",
            headers={"Authorization": f"Bearer {key}"},
            json={
                "model": model,
                "messages": [
                    {"role": "system", "content": SYSTEM},
                    {"role": "user", "content":
                     f"{brief}\n\n输出这首歌每个段落的和声编排指令。段落边界可以合并相邻同质段落, "
                     f"但必须覆盖所有有人声的时间。"},
                ],
                "response_format": {"type": "json_schema", "json_schema": {
                    "name": "harmony_directives", "strict": True, "schema": DIRECTIVE_SCHEMA}},
            }, timeout=180)
        r.raise_for_status()
        txt = r.json()["choices"][0]["message"]["content"]
        txt = txt.strip().removeprefix("```json").removeprefix("```").removesuffix("```")
        directives = json.loads(txt)
    except Exception as e:
        print(f"[director] LLM 失败 ({e}), 回落纯规则", file=sys.stderr)
        directives = {"sections": []}   # 空指令 = planner 用默认 SECTION_RULES
    json.dump(directives, open(out_path, 'w'), ensure_ascii=False, indent=1)
    print(f"[director] {len(directives['sections'])} 段指令 -> {out_path}")
    for s in directives['sections']:
        print(f"  {s['start']:.0f}-{s['end']:.0f}s voices={s['voices']} "
              f"{s['h1_style']}/{s['h2_style']} {s['direction']} | {s['why']}")


if __name__ == '__main__':
    direct(sys.argv[1], sys.argv[2])
