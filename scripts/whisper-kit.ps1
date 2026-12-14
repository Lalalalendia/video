# Build an offline runtime. The application itself never downloads an executable or a model.
$ErrorActionPreference = 'Stop'
$root = Join-Path $PWD 'dist/speech'
New-Item $root -ItemType Directory -Force | Out-Null
function Get-VerifiedFile($Uri, $File, $Hash) {
    curl.exe -fsSL --retry 3 --connect-timeout 30 --max-time 480 $Uri -o $File
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash $File -Algorithm SHA256).Hash -ne $Hash) {
        throw "Cannot verify $File"
    }
}

$source = 'whisper-src'
$build = 'whisper-build'
cmake -S $source -B $build -A x64 -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_BUILD_EXAMPLES=ON -DGGML_OPENMP=OFF -DGGML_NATIVE=OFF -DGGML_AVX2=ON -DGGML_AVX=ON -DGGML_FMA=ON -DGGML_F16C=ON -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded
if ($LASTEXITCODE) { throw 'CMake configuration failed' }
cmake --build $build --config Release --target whisper-cli --parallel 4
if ($LASTEXITCODE) { throw 'Cannot compile whisper-cli' }
Copy-Item "$build/bin/Release/whisper-cli.exe" $root
Copy-Item "$source/LICENSE" "$root/whisper.cpp-LICENSE.txt"
Get-VerifiedFile 'https://raw.githubusercontent.com/openai/whisper/86098128c0b4f24f0e2aa2994de830614b474227/LICENSE' "$root/Whisper-LICENSE.txt" 'b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d'
Get-VerifiedFile 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin' "$root/model.bin" 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb'
& "$root/whisper-cli.exe" -m "$root/model.bin" -l en -f "$source/samples/jfk.wav" -ng -oj -of whisper-check -ml 42 -sow -bs 1 -t 4
if ($LASTEXITCODE) { throw 'Cannot run offline speech recognition' }
$check = Get-Content whisper-check.json -Raw | ConvertFrom-Json
if (($check.transcription.text -join " ") -notmatch 'country') { throw 'No reference words detected' }
