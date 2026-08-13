"""规则层 (转谱+编排+渲染+可选LLM导演) 部署到 Modal。
v2: flac 传输(体积减半) + 导演调用内置(省一次往返) + 资源右移 (cpu8/mem4G)
部署:  modal deploy modal_rules.py
"""
import modal

app = modal.App("harmony-rules")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install("librosa", "soundfile", "python-stretch", "scipy", "numpy", "requests")
    .add_local_file("harmony_poc.py", "/rules/harmony_poc.py")
    .add_local_file("llm_director.py", "/rules/llm_director.py")
)


@app.function(image=image, cpu=8, memory=4096, timeout=1200)
def analyze_render(vocals: bytes, sections: str, chords: str,
                   directives: str = None, notes_cache: str = None,
                   preset: str = "down", director: dict = None) -> dict:
    """vocals 支持 flac/wav 字节。director={'base','key','model'} 时在容器内完成
    LLM 导演 + 重排 (单次往返)。返回 {文件名: 字节}, 音频为 flac。"""
    import subprocess, os, glob, json, sys
    import soundfile as sf
    os.makedirs("/tmp/w", exist_ok=True)
    open("/tmp/w/vocals.in", "wb").write(vocals)
    y, sr = sf.read("/tmp/w/vocals.in", dtype="float32")
    sf.write("/tmp/w/vocals.wav", y, sr)
    open("/tmp/w/sections.json", "w").write(sections)
    open("/tmp/w/chords.json", "w").write(chords)

    def render(dirs_path=None):
        cmd = ["python", "/rules/harmony_poc.py", "/tmp/w/vocals.wav",
               "--preset", preset, "--sections", "/tmp/w/sections.json",
               "--chords", "/tmp/w/chords.json", "--humanize", "--renderer", "stretch",
               "--notes-cache", "/tmp/w/notes.json", "-o", "/tmp/w/rules"]
        if dirs_path:
            cmd += ["--directives", dirs_path]
        subprocess.run(cmd, check=True)

    if notes_cache:
        open("/tmp/w/notes.json", "w").write(notes_cache)
    dirs_path = None
    if directives:
        open("/tmp/w/directives.json", "w").write(directives)
        dirs_path = "/tmp/w/directives.json"
    render(dirs_path)

    if director and not directives:   # 容器内直接跑 LLM 导演 + 重排, 省一次往返
        sys.path.insert(0, "/rules")
        os.environ.update({"LLM_BASE_URL": director["base"],
                           "LLM_API_KEY": director["key"],
                           "LLM_MODEL": director.get("model", "gpt-5.4-mini")})
        import llm_director
        llm_director.direct("/tmp/w", "/tmp/w/directives.json")
        if json.load(open("/tmp/w/directives.json")).get("sections"):
            render("/tmp/w/directives.json")

    out = {}
    for p in glob.glob("/tmp/w/rules/*"):
        name = os.path.basename(p)
        if name.startswith("RAW_"):
            a, asr = sf.read(p, dtype="float32")
            fp = p + ".flac"
            sf.write(fp, a, asr, subtype="PCM_16")
            out[name.replace(".wav", ".flac")] = open(fp, "rb").read()
        elif name == "plan.json":
            out[name] = open(p, "rb").read()
    out["notes.json"] = open("/tmp/w/notes.json", "rb").read()
    if os.path.exists("/tmp/w/directives.json"):
        out["directives.json"] = open("/tmp/w/directives.json", "rb").read()
    return out
