#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="${SCRIPT_DIR}/venv"

if [ ! -x "${VENV_DIR}/bin/python" ]; then
  echo "Creating Python virtual environment in ${VENV_DIR}..."
  python3 -m venv "${VENV_DIR}"
fi

echo "Upgrading pip..."
"${VENV_DIR}/bin/python" -m pip install --upgrade pip
"${VENV_DIR}/bin/python" -m pip uninstall -y torch torchvision torchaudio || true

echo "Installing PyTorch with CUDA 12.8 (cu128)..."
"${VENV_DIR}/bin/python" -m pip install --no-cache-dir torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128

echo "Installing VoxCPM2 and soundfile..."
"${VENV_DIR}/bin/python" -m pip install -r "${SCRIPT_DIR:-$(dirname "$0")}/requirements-audio.txt"

"${VENV_DIR}/bin/python" -c "import torch; print('PyTorch:', torch.__version__, '| CUDA:', torch.cuda.is_available()); x = torch.randn(1, device='cuda'); print('GPU tensor test passed:', x)"
echo "VoxCPM2 CUDA 12.8 Python environment is ready!"
