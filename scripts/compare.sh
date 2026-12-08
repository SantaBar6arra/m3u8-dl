#!/usr/bin/env bash
# Compares two MP4 files, e.g. the extension's output and urls.fsx's for the
# same video: stream parameters, frame counts, decoded video and audio frame
# hashes, and every packet's timing and size. Exits 0 only if the decoded
# frames match; the packet check reports whether the timing is identical too.
#
#   scripts/compare.sh extension.mp4 urls-fsx.mp4
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 a.mp4 b.mp4" >&2
  exit 2
fi

streams() {
  ffprobe -v error -count_frames \
    -show_entries stream=index,codec_type,codec_name,profile,width,height,r_frame_rate,sample_rate,channels,nb_read_frames,duration \
    -show_entries format=duration -of compact "$1"
}

hashes() {
  ffmpeg -v error -i "$1" -map "$2" -f framemd5 - | grep -v '^#' |
    awk -F, '{ print $NF }'
}

packets() {
  ffprobe -v error -show_entries packet=stream_index,pts,dts,duration,size \
    -of csv=p=0 "$1" | md5sum | cut -d' ' -f1
}

echo "== $1"
streams "$1"
echo "== $2"
streams "$2"

ha=$(mktemp)
hb=$(mktemp)
trap 'rm -f "$ha" "$hb"' EXIT
fail=0
for stream in 0:v:0 0:a:0; do
  hashes "$1" "$stream" >"$ha"
  hashes "$2" "$stream" >"$hb"
  echo "$stream frames hashed: $(wc -l <"$ha") vs $(wc -l <"$hb")"
  if cmp -s "$ha" "$hb"; then
    echo "  identical"
  else
    echo "  DIFFERENT"
    fail=1
  fi
done
if [ "$(packets "$1")" = "$(packets "$2")" ]; then
  echo "packets: identical timing and sizes"
else
  echo "packets: timing or sizes differ"
fi
if [ "$fail" -eq 0 ]; then
  echo "PASS: decoded video and audio frames are identical"
else
  echo "FAIL: decoded frames differ"
  exit 1
fi
