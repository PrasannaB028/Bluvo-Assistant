"""
Downloads Qwen2.5-1.5B-Instruct GGUF model into the local /models folder.
Run once before starting the backend.
"""
import sys
from pathlib import Path

MODELS_DIR = Path(__file__).parent / "models"
MODELS_DIR.mkdir(exist_ok=True)

REPO_ID = "Qwen/Qwen2.5-1.5B-Instruct-GGUF"
FILENAME = "qwen2.5-1.5b-instruct-q4_k_m.gguf"
TARGET = MODELS_DIR / FILENAME


def main():
    if TARGET.exists():
        print(f"Model already exists: {TARGET}")
        print(f"Size: {TARGET.stat().st_size / 1e9:.2f} GB")
        return

    print(f"Downloading {FILENAME} from HuggingFace...")
    print("This is ~1 GB, may take several minutes on first run.\n")

    try:
        from huggingface_hub import hf_hub_download
    except ImportError:
        print("Install huggingface_hub first: pip install huggingface_hub")
        sys.exit(1)

    path = hf_hub_download(
        repo_id=REPO_ID,
        filename=FILENAME,
        local_dir=str(MODELS_DIR),
        local_dir_use_symlinks=False,
    )
    print(f"\nModel saved to: {path}")
    print("Ready. Run start.bat to launch the backend.")


if __name__ == "__main__":
    main()
