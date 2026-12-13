$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VenvDir = Join-Path $ScriptDir "venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"

if (-not (Test-Path $VenvPython)) {
  Write-Host "Creating Python virtual environment in $VenvDir..." -ForegroundColor Cyan
  python -m venv $VenvDir
}

Write-Host "Upgrading pip in virtual environment..." -ForegroundColor Cyan
& $VenvPython -m pip install --upgrade pip

Write-Host "Removing old PyTorch builds (if any)..." -ForegroundColor Cyan
& $VenvPython -m pip uninstall -y torch torchvision torchaudio

Write-Host "Installing PyTorch with CUDA 12.8 (cu128) for RTX 50-series (sm_120)..." -ForegroundColor Cyan
& $VenvPython -m pip install --no-cache-dir torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128

Write-Host "Installing audio stack (VoxCPM2, DeepFilterNet, earshot, Whisper)..." -ForegroundColor Cyan
& $VenvPython -m pip install -r (Join-Path $ScriptDir "requirements-audio.txt")

Write-Host "Verifying CUDA sm_120 tensor execution..." -ForegroundColor Cyan
& $VenvPython -c "import torch; print('PyTorch:', torch.__version__, '| CUDA:', torch.cuda.is_available(), '| Device:', torch.cuda.get_device_name(0)); x = torch.randn(1, device='cuda'); print('GPU tensor test passed:', x)"

Write-Host "Checking every audio layer..." -ForegroundColor Cyan
& $VenvPython (Join-Path $ScriptDir "audio_doctor.py")

Write-Host "VoxCPM2 CUDA 12.8 Python environment is ready!" -ForegroundColor Green
