"""规则层 (转谱+编排+渲染) 部署到 Modal 16 核 CPU 容器。
VPS 4 核跑 8 分钟的活, 这里 ~1.5 分钟, 每首约 $0.04。
部署:  modal deploy modal_rules.py
"""
import modal

app = modal.App("harmony-rules")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install("librosa", "soundfile", "python-stretch", "scipy", "numpy")
    .add_local_file("harmony_poc.py", "/rules/harmony_poc.py")
)


@app.function(image=image, cpu=16, memory=8192, timeout=1200)
def analyze_render(vocals: bytes, sections: str, chords: str,
                   directives: str = None, notes_cache: str = None,
                   preset: str = "down") -> dict:
    """输入人声 wav 字节 + 分析 json 字符串, 返回 {文件名: 字节} 的 rules 产物。
    notes_cache: 传入上次的音符缓存 json 字符串可跳过 pyin (导演二次编排用)"""
    import subprocess, os, glob, json
    os.makedirs("/tmp/w", exist_ok=True)
    open("/tmp/w/vocals.wav", "wb").write(vocals)
    open("/tmp/w/sections.json", "w").write(sections)
    open("/tmp/w/chords.json", "w").write(chords)
    cmd = ["python", "/rules/harmony_poc.py", "/tmp/w/vocals.wav",
           "--preset", preset, "--sections", "/tmp/w/sections.json",
           "--chords", "/tmp/w/chords.json", "--humanize", "--renderer", "stretch",
           "--notes-cache", "/tmp/w/notes.json", "-o", "/tmp/w/rules"]
    if notes_cache:
        open("/tmp/w/notes.json", "w").write(notes_cache)
    if directives:
        open("/tmp/w/directives.json", "w").write(directives)
        cmd += ["--directives", "/tmp/w/directives.json"]
    subprocess.run(cmd, check=True)
    out = {}
    for p in glob.glob("/tmp/w/rules/*"):
        name = os.path.basename(p)
        if name.startswith("RAW_") or name == "plan.json":
            out[name] = open(p, "rb").read()
    out["notes.json"] = open("/tmp/w/notes.json", "rb").read()
    return out
