import { describe, expect, it } from "vitest";
import { parsePlaylist } from "../hls/parse";
import type { MediaPlaylist } from "../hls/types";
import {
  FFMPEG_ARGS,
  ffmpegArgs,
  OUTPUT_FILE,
  planSubtitles,
  planTrack,
  rootArgs,
  subtitleTitle,
} from "./remux";

function media(text: string): MediaPlaylist {
  const r = parsePlaylist(text, "https://cdn.example/v/index.m3u8");
  if (!r.ok || r.playlist.kind !== "media") {
    throw new Error("not a media playlist");
  }
  return r.playlist;
}

describe("FFMPEG_ARGS", () => {
  it("is urls.fsx's ffmpeg call", () => {
    expect(FFMPEG_ARGS.join(" ")).toBe(
      "-hide_banner -loglevel warning -stats -y " +
        "-protocol_whitelist file,crypto,data -i index-local.m3u8 " +
        "-map 0:v:0 -map 0:a:0 -c copy -bsf:a aac_adtstoasc " +
        "-movflags +faststart output.mp4",
    );
  });

  it("is used unchanged without separate audio or subtitles", () => {
    expect(ffmpegArgs(false)).toBe(FFMPEG_ARGS);
    expect(ffmpegArgs(false, [])).toBe(FFMPEG_ARGS);
  });

  it("adds subtitle files as inputs, converted to mov_text and named", () => {
    const subs = [
      { name: "subtitles_1.vtt", title: "en" },
      { name: "subtitles_2.vtt", title: "de" },
    ];
    expect(ffmpegArgs(false, subs).join(" ")).toBe(
      "-hide_banner -loglevel warning -stats -y " +
        "-protocol_whitelist file,crypto,data -i index-local.m3u8 " +
        "-i subtitles_1.vtt -i subtitles_2.vtt " +
        "-map 0:v:0 -map 0:a:0 -map 1:s:0 -map 2:s:0 " +
        "-c copy -c:s mov_text -bsf:a aac_adtstoasc -movflags +faststart " +
        "-metadata:s:s:0 handler_name=en -metadata:s:s:1 handler_name=de output.mp4",
    );
  });

  it("numbers subtitle inputs after a separate audio input", () => {
    const subs = [{ name: "subtitles_1.vtt", title: "en" }];
    expect(ffmpegArgs(true, subs).join(" ")).toBe(
      "-hide_banner -loglevel warning -stats -y " +
        "-protocol_whitelist file,crypto,data -i index-local.m3u8 " +
        "-i audio-local.m3u8 -i subtitles_1.vtt " +
        "-map 0:v:0 -map 1:a:0 -map 2:s:0 " +
        "-c copy -c:s mov_text -bsf:a aac_adtstoasc -movflags +faststart " +
        "-metadata:s:s:0 handler_name=en output.mp4",
    );
  });

  it("adds the audio copy as a second input and maps audio from it", () => {
    expect(ffmpegArgs(true).join(" ")).toBe(
      "-hide_banner -loglevel warning -stats -y " +
        "-protocol_whitelist file,crypto,data -i index-local.m3u8 " +
        "-i audio-local.m3u8 -map 0:v:0 -map 1:a:0 -c copy " +
        "-bsf:a aac_adtstoasc -movflags +faststart output.mp4",
    );
  });
});

describe("rootArgs", () => {
  it("only moves the inputs and the output into their folders", () => {
    expect(
      rootArgs(ffmpegArgs(true), OUTPUT_FILE, "/in", "/out").join(" "),
    ).toBe(
      "-hide_banner -loglevel warning -stats -y " +
        "-protocol_whitelist file,crypto,data -i /in/index-local.m3u8 " +
        "-i /in/audio-local.m3u8 -map 0:v:0 -map 1:a:0 -c copy " +
        "-bsf:a aac_adtstoasc -movflags +faststart /out/output.mp4",
    );
    const subs = [{ name: "subtitles_1.vtt", title: "en" }];
    expect(
      rootArgs(ffmpegArgs(false, subs), OUTPUT_FILE, "/in", "/out"),
    ).toEqual(
      expect.arrayContaining(["/in/subtitles_1.vtt", "/out/output.mp4"]),
    );
  });
});

describe("planSubtitles", () => {
  it("names the files in order and titles them after the URL", () => {
    const { downloads, inputs } = planSubtitles([
      "https://cdn.example/subs/English%20(CC).vtt?sig=1",
      "https://cdn.example/api/subtitles",
    ]);
    expect(downloads.map((d) => [d.name, d.container, d.label])).toEqual([
      ["subtitles_1.vtt", "vtt", "subtitles 1"],
      ["subtitles_2.vtt", "vtt", "subtitles 2"],
    ]);
    expect(inputs).toEqual([
      { name: "subtitles_1.vtt", title: "English (CC)" },
      { name: "subtitles_2.vtt", title: "subtitles" },
    ]);
  });

  it("falls back to a numbered title", () => {
    expect(subtitleTitle("https://cdn.example/", 2)).toBe("Subtitles 3");
  });
});

describe("planTrack", () => {
  it("names MPEG-TS segments like urls.fsx and drops key tags", () => {
    const text = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:5",
      '#EXT-X-KEY:METHOD=AES-128,URI="https://k.example/key"',
      "#EXTINF:5.0,",
      "https://cdn.example/a/seg-0001.ts?token=x",
      "",
      "#EXTINF:4.2,",
      "  relative/seg-0002.ts  ",
      "#EXT-X-ENDLIST",
    ].join("\r\n");
    const plan = planTrack(text, media(text), "video");
    expect(plan.playlist).toBe(
      [
        "#EXTM3U",
        "#EXT-X-TARGETDURATION:5",
        "#EXTINF:5.0,",
        "segment_1.ts",
        "",
        "#EXTINF:4.2,",
        "segment_2.ts",
        "#EXT-X-ENDLIST",
      ].join("\n"),
    );
    expect(plan.downloads.map((d) => [d.name, d.container])).toEqual([
      ["segment_1.ts", "ts"],
      ["segment_2.ts", "ts"],
    ]);
    // No IV attribute: the IV is the media sequence number.
    expect(plan.downloads[1]?.iv?.[15]).toBe(1);
  });

  it("downloads fMP4 init sections and byte ranges into their own files", () => {
    const text = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MAP:URI="main.mp4",BYTERANGE="720@0"
#EXT-X-BYTERANGE:1000@720
#EXTINF:4,
main.mp4
#EXT-X-BYTERANGE:900
#EXTINF:4,
main.mp4
#EXT-X-ENDLIST`;
    const plan = planTrack(text, media(text), "video");
    expect(plan.playlist).toBe(`#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MAP:URI="init_1.mp4"
#EXTINF:4,
segment_1.m4s
#EXTINF:4,
segment_2.m4s
#EXT-X-ENDLIST`);
    expect(
      plan.downloads.map((d) => [d.name, d.label, d.range, d.container]),
    ).toEqual([
      ["init_1.mp4", "video init section 1", { offset: 0, length: 720 }, "mp4"],
      [
        "segment_1.m4s",
        "video segment 1",
        { offset: 720, length: 1000 },
        "mp4",
      ],
      [
        "segment_2.m4s",
        "video segment 2",
        { offset: 1720, length: 900 },
        "mp4",
      ],
    ]);
  });

  it("gives an audio track its own names and keeps packed-audio extensions", () => {
    const text = "#EXTM3U\n#EXTINF:4,\nen/1.aac\n#EXTINF:4,\nen/2.aac\n";
    const plan = planTrack(text, media(text), "audio");
    expect(plan.downloads.map((d) => [d.name, d.container])).toEqual([
      ["audio_1.aac", "audio"],
      ["audio_2.aac", "audio"],
    ]);
    expect(plan.playlist).toBe(
      "#EXTM3U\n#EXTINF:4,\naudio_1.aac\n#EXTINF:4,\naudio_2.aac\n",
    );
  });

  it("refuses an encrypted init section without an IV", () => {
    const text = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="k"
#EXT-X-MAP:URI="init.mp4"
#EXTINF:4,
a.m4s`;
    expect(() => planTrack(text, media(text), "video")).toThrow(/no IV/);
  });
});
