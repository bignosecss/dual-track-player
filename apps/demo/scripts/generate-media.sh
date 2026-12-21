#!/usr/bin/env bash
set -euo pipefail

# Regenerates the three frozen demo assets with FFmpeg.
# Frame rasterization uses CoreText (render-frames.swift) because FFmpeg builds
# without libfreetype do not ship the drawtext filter. All audio synthesis and
# H.264/AAC encoding still happen in FFmpeg.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEMO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MEDIA_DIR="$DEMO_DIR/public/media"
RENDERER_SWIFT="$SCRIPT_DIR/render-frames.swift"

find_binary() {
  local override_name="$1"
  local binary_name="$2"
  shift 2
  local override_value="${!override_name:-}"
  if [[ -n "$override_value" ]]; then
    if [[ -x "$override_value" ]]; then
      printf '%s\n' "$override_value"
      return 0
    fi
    echo "error: $override_name is not executable: $override_value" >&2
    return 1
  fi
  local resolved
  if resolved="$(command -v "$binary_name" 2>/dev/null)"; then
    printf '%s\n' "$resolved"
    return 0
  fi
  local candidate
  for candidate in "$@"; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  echo "error: could not find $binary_name (set ${override_name} to override)" >&2
  return 1
}

FFMPEG="${FFMPEG:-$(find_binary FFMPEG ffmpeg /opt/homebrew/bin/ffmpeg /usr/local/bin/ffmpeg /usr/bin/ffmpeg)}"
FFPROBE="${FFPROBE:-$(find_binary FFPROBE ffprobe /opt/homebrew/bin/ffprobe /usr/local/bin/ffprobe /usr/bin/ffprobe)}"
SWIFT="${SWIFT:-$(find_binary SWIFT swift /usr/bin/swift /opt/homebrew/bin/swift)}"

if ! "$FFMPEG" -hide_banner -encoders 2>/dev/null | grep -q 'libx264'; then
  echo "error: ffmpeg at $FFMPEG must provide the libx264 encoder" >&2
  exit 1
fi
if ! "$FFMPEG" -hide_banner -encoders 2>/dev/null | grep -Eq '^[[:space:]]*A[^ ]*[[:space:]]+aac[[:space:]]'; then
  echo "error: ffmpeg at $FFMPEG must provide the aac encoder" >&2
  exit 1
fi
if [[ ! -f "$RENDERER_SWIFT" ]]; then
  echo "error: frame renderer not found: $RENDERER_SWIFT" >&2
  exit 1
fi

FONT_FILE="${FONT_FILE:-}"
if [[ -z "$FONT_FILE" ]]; then
  FONT_CANDIDATES=(
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
    "/System/Library/Fonts/Supplemental/Arial.ttf"
    "/System/Library/Fonts/Supplemental/Helvetica.ttc"
    "/System/Library/Fonts/Helvetica.ttc"
    "/Library/Fonts/Arial Bold.ttf"
    "/Library/Fonts/Arial.ttf"
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
    "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
  )
  for candidate in "${FONT_CANDIDATES[@]}"; do
    if [[ -f "$candidate" ]]; then
      FONT_FILE="$candidate"
      break
    fi
  done
fi
if [[ -z "$FONT_FILE" || ! -f "$FONT_FILE" ]]; then
  echo "error: no usable font file found; set FONT_FILE to a .ttf/.otf/.ttc path" >&2
  exit 1
fi

mkdir -p "$MEDIA_DIR"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/dual-track-media.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "ffmpeg: $FFMPEG"
echo "ffprobe: $FFPROBE"
echo "font: $FONT_FILE"
echo "output: $MEDIA_DIR"

echo "→ synthesizing complete-audio.m4a (60s, AAC-LC)"
"$FFMPEG" -hide_banner -loglevel error -y \
  -f lavfi -i "aevalsrc=exprs='0.32*sin(2*PI*110*t)*exp(-mod(t\,0.5)*7)+0.17*sin(2*PI*880*t)*exp(-mod(t\,1)*16)+0.045*sin(2*PI*220*t)+0.025*sin(2*PI*330*t)+0.2*if(lt(mod(t\,8)\,0.16)\,sin(2*PI*1320*t)*exp(-mod(t\,8)*14)\,0)':s=48000:d=60" \
  -c:a aac -profile:a aac_low -b:a 128k -ar 48000 -ac 2 \
  -movflags +faststart \
  "$TMP_DIR/complete-audio.m4a"

echo "→ rendering visual-loop.mp4 (8s, 30fps, silent loop)"
"$SWIFT" "$RENDERER_SWIFT" loop "$FONT_FILE" 640 360 30 240 \
  | "$FFMPEG" -hide_banner -loglevel error -y \
    -f rawvideo -pix_fmt bgra -s 640x360 -r 30 -i - \
    -an -c:v libx264 -preset veryfast -crf 24 \
    -profile:v high -level 3.1 -pix_fmt yuv420p -g 30 \
    -movflags +faststart \
    "$TMP_DIR/visual-loop.mp4"

echo "→ rendering edited.mp4 (20s, 30fps, H.264 + AAC)"
"$SWIFT" "$RENDERER_SWIFT" edited "$FONT_FILE" 640 360 30 600 \
  | "$FFMPEG" -hide_banner -loglevel error -y \
    -f rawvideo -pix_fmt bgra -s 640x360 -r 30 -i - \
    -f lavfi -i "aevalsrc=exprs='0.25*sin(2*PI*147*t)*exp(-mod(t\,0.5)*7)+0.18*sin(2*PI*660*t)*exp(-mod(t\,0.5)*18)+0.075*sin(2*PI*392*t)*exp(-mod(t\,2)*6)+0.045*sin(2*PI*294*t)':s=48000:d=20" \
    -map 0:v:0 -map 1:a:0 \
    -c:v libx264 -preset veryfast -crf 25 \
    -profile:v high -level 3.1 -pix_fmt yuv420p -g 30 \
    -c:a aac -profile:a aac_low -b:a 96k -ar 48000 -ac 2 \
    -t 20 -movflags +faststart \
    "$TMP_DIR/edited.mp4"

mv -f "$TMP_DIR/complete-audio.m4a" "$MEDIA_DIR/complete-audio.m4a"
mv -f "$TMP_DIR/visual-loop.mp4" "$MEDIA_DIR/visual-loop.mp4"
mv -f "$TMP_DIR/edited.mp4" "$MEDIA_DIR/edited.mp4"

echo
echo "ffprobe summary:"
total_bytes=0
for name in complete-audio.m4a visual-loop.mp4 edited.mp4; do
  path="$MEDIA_DIR/$name"
  duration="$("$FFPROBE" -v error -show_entries format=duration -of csv=p=0 "$path")"
  bytes="$(wc -c < "$path" | tr -d ' ')"
  total_bytes=$((total_bytes + bytes))
  video="$("$FFPROBE" -v error -select_streams v:0 -show_entries stream=codec_name,profile,width,height,r_frame_rate,pix_fmt -of csv=p=0 "$path")"
  audio="$("$FFPROBE" -v error -select_streams a:0 -show_entries stream=codec_name,profile,sample_rate,channels,bit_rate -of csv=p=0 "$path")"
  printf '%-20s duration=%ss bytes=%s\n' "$name" "$duration" "$bytes"
  if [[ -n "$video" ]]; then
    printf '%22s %s\n' "video:" "$video"
  fi
  if [[ -n "$audio" ]]; then
    printf '%22s %s\n' "audio:" "$audio"
  fi
done
printf 'total: %s bytes (limit 5242880)\n' "$total_bytes"
if (( total_bytes > 5242880 )); then
  echo "error: media total exceeds 5 MB" >&2
  exit 1
fi
