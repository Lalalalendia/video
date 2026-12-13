$ErrorActionPreference = 'Stop'
$root = Join-Path $PWD 'dist'
New-Item $root -ItemType Directory -Force | Out-Null
$url = 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip'
curl.exe -fsSL --retry 3 $url -o ffmpeg.zip
if ($LASTEXITCODE -ne 0 -or (Get-FileHash ffmpeg.zip).Hash -ne 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd') { throw 'Unexpected FFmpeg archive' }
Expand-Archive ffmpeg.zip -DestinationPath ffmpeg-kit -Force
$kit = Resolve-Path 'ffmpeg-kit/ffmpeg-9.1-essentials_build'
Copy-Item "$kit/bin/ffmpeg.exe","$kit/bin/ffprobe.exe" $root
Copy-Item "$kit/LICENSE" "$root/FFmpeg-LICENSE.txt"
Copy-Item "$kit/README.txt" "$root/FFmpeg-README.txt"
