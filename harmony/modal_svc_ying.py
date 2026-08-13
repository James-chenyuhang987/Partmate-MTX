"""YingMusic-SVC 部署到 Modal (A10G)。
巨人网络 2025-12 开源, seed-vc 同架构为歌声重训, MIT 许可。
部署:  modal deploy modal_svc_ying.py
调用:  svc_cloud.py --app harmony-svc-ying (同一套 convert 接口)
"""
import modal

app = modal.App("harmony-svc-ying")
vol = modal.Volume.from_name("yingsvc-cache", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.10")
    .apt_install("git", "ffmpeg", "sox", "libsox-fmt-all")
    .run_commands(
        "git clone --depth 1 https://github.com/GiantAILab/YingMusic-SVC /ying",
        # requirements 里 nightly 和钉死版本并存, 去掉 nightly 三行用钉死的 cu121 轮子
        "grep -v 'index-url' /ying/requirements.txt | grep -v '^torch --pre\\|^torchvision --pre\\|^torchaudio --pre' > /tmp/req.txt",
        "pip install -r /tmp/req.txt",
        "pip install torchcodec || true",
    )
)


@app.function(image=image, gpu="A10G", volumes={"/ying/checkpoints": vol}, timeout=1800)
def convert(source: bytes, target: bytes, diffusion_steps: int = 50) -> bytes:
    import subprocess, os, glob, shutil
    from huggingface_hub import hf_hub_download
    os.chdir("/ying")
    ckpt = hf_hub_download("GiantAILab/YingMusic-SVC", "YingMusic-SVC-full.pt",
                           cache_dir="/ying/checkpoints/hf_cache")
    open("/tmp/src.wav", "wb").write(source)
    open("/tmp/ref.wav", "wb").write(target)
    shutil.rmtree("outputs/modal_job", ignore_errors=True)
    subprocess.run(
        ["python", "my_inference.py", "--source", "/tmp/src.wav", "--target", "/tmp/ref.wav",
         "--diffusion-steps", str(diffusion_steps), "--checkpoint", ckpt,
         "--config", "configs/YingMusic-SVC.yml", "--expname", "modal_job",
         "--cuda", "0", "--fp16", "True"],
        check=True)
    vol.commit()
    out = glob.glob("outputs/modal_job/*.wav")[0]
    return open(out, "rb").read()
