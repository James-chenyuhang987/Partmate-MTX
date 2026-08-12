"""seed-vc 部署到 Modal (A10G, 按秒计费, 不用不花钱)
部署:  modal deploy modal_svc.py
调用:  svc_cloud.py (见同目录)
模型权重缓存在 Volume, 首次调用下载一次后复用
"""
import modal

app = modal.App("harmony-svc")
vol = modal.Volume.from_name("seedvc-cache", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.10")
    .apt_install("git", "ffmpeg")
    .run_commands(
        "git clone --depth 1 https://github.com/Plachtaa/seed-vc /seed-vc",
        "pip install -r /seed-vc/requirements.txt",
        "pip install torchcodec",
    )
)


@app.function(image=image, gpu="A10G", volumes={"/seed-vc/checkpoints": vol},
              timeout=1800)
def convert(source: bytes, target: bytes, diffusion_steps: int = 30) -> bytes:
    import subprocess, os, glob, shutil
    os.chdir("/seed-vc")
    shutil.rmtree("/tmp/out", ignore_errors=True)
    open("/tmp/src.wav", "wb").write(source)
    open("/tmp/ref.wav", "wb").write(target)
    subprocess.run(
        ["python", "inference.py", "--source", "/tmp/src.wav", "--target", "/tmp/ref.wav",
         "--output", "/tmp/out", "--diffusion-steps", str(diffusion_steps),
         "--f0-condition", "True", "--auto-f0-adjust", "False"],
        check=True)
    vol.commit()   # 首次运行下载的权重存回 Volume
    return open(glob.glob("/tmp/out/*.wav")[0], "rb").read()
