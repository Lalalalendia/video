$ErrorActionPreference = 'Stop'
$root = Join-Path $PWD 'dist/intelligence'
New-Item $root -ItemType Directory -Force | Out-Null
function Fetch-Asset($Uri,$Name,$Hash) {
    $out = Join-Path $root $Name
    curl.exe -fsSL --retry 4 --connect-timeout 30 --max-time 480 $Uri -o $out
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash $out -Algorithm SHA256).Hash -ne $Hash) {
        throw "Failed to verify $Name"
    }
}

Fetch-Asset 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip' runtime.zip '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3'
Expand-Archive "$root/runtime.zip" -DestinationPath $root -Force
Remove-Item "$root/runtime.zip"
@("python312.zip",".","packages") | Set-Content -Encoding ascii "$root/python312._pth"
python -m pip install --only-binary=:all: --platform win_amd64 --python-version 3.12 --implementation cp --abi cp312 --abi abi3 --no-compile --no-deps --require-hashes --target "$root/packages" -r scripts/engine-windows.txt
if ($LASTEXITCODE) { throw 'Cannot install pinned wheels' }
# Bundle the x64 MSVC C++ runtime used by ORT and OpenCV, including its notices.
$redist = Get-ChildItem 'C:/Program Files/Microsoft Visual Studio/2022/Enterprise/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT' -Directory | Sort-Object FullName -Descending | Select-Object -First 1
if (!$redist) { throw 'MSVC redistributable unavailable' }
Copy-Item "$($redist.FullName)/*.dll" $root -Force
$base='https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/resolve/e8f8c211226b894fcb81acc59f3b34ba3efd5f42'
Fetch-Asset "$base/onnx/model_quint8_avx2.onnx" semantic.onnx '98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f'
Fetch-Asset "$base/tokenizer.json" tokenizer.json '2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8'
Fetch-Asset 'https://www.apache.org/licenses/LICENSE-2.0.txt' MiniLM-LICENSE.txt 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
$face='opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet'
Fetch-Asset "https://media.githubusercontent.com/media/$face/face_detection_yunet_2023mar.onnx" face.onnx '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4'
Fetch-Asset "https://raw.githubusercontent.com/$face/LICENSE" YuNet-LICENSE.txt 'c83b8120c50ccbd4c4f96edf53141bdd566ebb8f8e9227e415326aa1b1aba958'
$silero='https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4'
Fetch-Asset "$silero/src/silero_vad/data/silero_vad.onnx" voice.onnx 'f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31'
Fetch-Asset "$silero/LICENSE" Silero-LICENSE.txt '2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b'
Copy-Item engine/*.py $root
Fetch-Asset 'https://raw.githubusercontent.com/scikit-image/scikit-image/v0.24.0/skimage/data/astronaut.png' test.png '88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5'
Push-Location $root
try {
    & ./python.exe -I -B check.py
    if ($LASTEXITCODE) { throw 'Offline model check failed' }
    Move-Item test.png ../../portrait.png -Force
    Remove-Item check.py
} finally { Pop-Location }
