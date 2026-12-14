#!/usr/bin/env bash
# Builds the HLS test streams under test/fixtures (gitignored, prettierignored).
# Close to the probed target streams: H.264 High + AAC-LC 44.1 kHz stereo in
# MPEG-TS, 4 s segments, 30 s total, media sequence starting at 1.
#
#   plain/   relative segment_<n>.ts URIs, no encryption
#   aes/     AES-128, explicit IV in #EXT-X-KEY
#   aes-noiv/ AES-128 via openssl, no IV attribute (IV = media sequence)
#   midgop/  like the real target streams: 674x480 at 23.98 fps, B-frames,
#            5 s segments cut by time, so most segments start mid-GOP
#   low/     a second, smaller rendition of the same content
#   master/  master playlist pointing at ../plain and ../low
#   fmp4/    fMP4/CMAF: #EXT-X-MAP init section + .m4s segments
#   tsrange/ one MPEG-TS file addressed with #EXT-X-BYTERANGE
#   fmp4range/ one fMP4 file, init section and segments as byte ranges
#   disc/    plain/ with an #EXT-X-DISCONTINUITY before segment 5
#   sepaudio/ master playlist with a video-only fMP4 variant and separate
#            audio renditions (English, DEFAULT=YES Deutsch), like CMAF sites
#   subs/    WebVTT files for plain/ (en.vtt, de.vtt), like a site's <track>
#   index.html  page that fetches ?p=<playlist> (and each ?s=<subtitles>) so
#            webRequest can see them
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/test/fixtures"
rm -rf "$out"
mkdir -p "$out"/{plain,aes,aes-noiv,low,master,midgop,fmp4,tsrange,fmp4range,disc}
mkdir -p "$out"/sepaudio/{video,en,de} "$out"/subs

src=(-f lavfi -i "testsrc2=size=640x360:rate=25"
  -f lavfi -i "sine=frequency=440:sample_rate=44100"
  -t 30 -ac 2)
h264=(-c:v libx264 -profile:v high -preset veryfast -g 50 -keyint_min 50
  -sc_threshold 0 -pix_fmt yuv420p)
aac=(-c:a aac -b:a 128k -ar 44100)
hls=(-f hls -hls_time 4 -hls_playlist_type vod -start_number 1)

ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }

ff "${src[@]}" "${h264[@]}" -b:v 600k "${aac[@]}" "${hls[@]}" \
  -hls_segment_filename "$out/plain/segment_%d.ts" "$out/plain/index.m3u8"

# libx264's default GOP (250 frames, ~10 s) is longer than a segment, and
# split_by_time cuts without waiting for a keyframe.
ff -f lavfi -i "testsrc2=size=674x480:rate=24000/1001" \
  -f lavfi -i "sine=frequency=440:sample_rate=44100" -t 30 -ac 2 \
  -c:v libx264 -profile:v high -preset veryfast -bf 3 -pix_fmt yuv420p \
  -b:v 500k -c:a aac -b:a 64k -ar 44100 \
  -f hls -hls_time 5 -hls_flags split_by_time -hls_playlist_type vod \
  -start_number 1 -hls_segment_filename "$out/midgop/segment_%d.ts" \
  "$out/midgop/index.m3u8"

# 16-byte key, served next to the playlists as key.bin
head -c 16 /dev/urandom >"$out/aes/key.bin"
cp "$out/aes/key.bin" "$out/aes-noiv/key.bin"

printf 'key.bin\n%s\n%s\n' "$out/aes/key.bin" \
  "00112233445566778899aabbccddeeff" >"$out/aes/keyinfo"
ff "${src[@]}" "${h264[@]}" -b:v 600k "${aac[@]}" "${hls[@]}" \
  -hls_key_info_file "$out/aes/keyinfo" \
  -hls_segment_filename "$out/aes/segment_%d.ts" "$out/aes/index.m3u8"

# ffmpeg always writes an explicit IV, so the no-IV variant is built by hand:
# each plain segment encrypted with IV = its media sequence number
# (RFC 8216 5.2), and a playlist whose #EXT-X-KEY has no IV attribute.
key_hex=$(od -An -tx1 "$out/aes-noiv/key.bin" | tr -d ' \n')
for f in "$out"/plain/segment_*.ts; do
  n=$(basename "$f" .ts)
  n=${n#segment_}
  openssl enc -aes-128-cbc -K "$key_hex" -iv "$(printf '%032x' "$n")" \
    -in "$f" -out "$out/aes-noiv/segment_$n.ts"
done
sed 's|^#EXT-X-MEDIA-SEQUENCE:1$|&\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"|' \
  "$out/plain/index.m3u8" >"$out/aes-noiv/index.m3u8"

ff "${src[@]}" -vf scale=320:180 "${h264[@]}" -b:v 200k "${aac[@]}" \
  "${hls[@]}" -hls_segment_filename "$out/low/segment_%d.ts" \
  "$out/low/index.m3u8"

cat >"$out/master/index.m3u8" <<'EOF'
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=350000,RESOLUTION=320x180,CODECS="avc1.64000d,mp4a.40.2"
../low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"
../plain/index.m3u8
EOF

ff "${src[@]}" "${h264[@]}" -b:v 600k "${aac[@]}" "${hls[@]}" \
  -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 \
  -hls_segment_filename "$out/fmp4/segment_%d.m4s" "$out/fmp4/index.m3u8"

ff "${src[@]}" "${h264[@]}" -b:v 600k "${aac[@]}" "${hls[@]}" \
  -hls_flags single_file "$out/tsrange/index.m3u8"

ff "${src[@]}" "${h264[@]}" -b:v 600k "${aac[@]}" "${hls[@]}" \
  -hls_segment_type fmp4 -hls_flags single_file "$out/fmp4range/index.m3u8"

# plain/'s segments with a discontinuity tag before the 5th one.
awk '/^#EXTINF/ { n++; if (n == 5) print "#EXT-X-DISCONTINUITY" }
     /^segment_/ { $0 = "../plain/" $0 } { print }' \
  "$out/plain/index.m3u8" >"$out/disc/index.m3u8"

# Separate audio: the video variant has no audio track at all, so a download
# without the audio rendition would fail on -map 0:a:0.
fmp4=(-hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4)
ff -f lavfi -i "testsrc2=size=640x360:rate=25" -t 30 "${h264[@]}" -b:v 600k \
  "${hls[@]}" "${fmp4[@]}" \
  -hls_segment_filename "$out/sepaudio/video/v_%d.m4s" \
  "$out/sepaudio/video/index.m3u8"
for lang in en:440 de:880; do
  ff -f lavfi -i "sine=frequency=${lang#*:}:sample_rate=44100" -t 30 -ac 2 \
    "${aac[@]}" "${hls[@]}" "${fmp4[@]}" \
    -hls_segment_filename "$out/sepaudio/${lang%:*}/a_%d.m4s" \
    "$out/sepaudio/${lang%:*}/index.m3u8"
done
cat >"$out/sepaudio/index.m3u8" <<'EOF'
#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="en/index.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Deutsch",LANGUAGE="de",DEFAULT=YES,AUTOSELECT=YES,URI="de/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="aud"
video/index.m3u8
EOF

# Subtitles for the 30 s plain/ stream. The first cue starts at 5 s, so a
# track whose times were shifted to the first cue would show it at 0 s.
cat >"$out/subs/en.vtt" <<'EOF'
WEBVTT

00:00:05.000 --> 00:00:07.000
Hello from the first cue

00:00:12.500 --> 00:00:15.000
And a second one
EOF
cat >"$out/subs/de.vtt" <<'EOF'
WEBVTT

00:00:05.000 --> 00:00:07.000
Hallo vom ersten Untertitel
EOF

cat >"$out/index.html" <<'EOF'
<!doctype html>
<meta charset="utf-8" />
<title>m3u8dl fixture page</title>
<p>Fetches the playlist named in <code>?p=</code> (default plain/index.m3u8)
and each subtitle file named in <code>?s=</code>.</p>
<pre id="out"></pre>
<pre id="subs"></pre>
<script>
  const q = new URLSearchParams(location.search);
  const p = q.get("p") || "plain/index.m3u8";
  fetch(p).then((r) => r.text()).then((t) => {
    document.getElementById("out").textContent = t;
  });
  Promise.all(q.getAll("s").map((s) => fetch(s).then((r) => r.text())))
    .then((ts) => {
      document.getElementById("subs").textContent = ts.join("\n");
    });
</script>
EOF

echo "fixtures written to $out"
