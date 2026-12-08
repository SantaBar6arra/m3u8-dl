#!/usr/bin/env -S dotnet fsi --

// Downloads the urls listed in a playlist/text file, points a copy of it at
// the local files, then remuxes that into an .mp4 (stream copy, no
// re-encoding). The segments and the copy are deleted once the .mp4 is there;
// the original playlist is never touched.
//
// usage: ./urls.fsx -p <playlist> [-o <dir>] [-t <n>] [--keep]

#r "nuget: Argu"

open System
open System.Diagnostics
open System.IO
open System.Net.Http
open Argu

type Args =
    | [<AltCommandLine("-p"); Mandatory; Unique>] Playlist of path: string
    | [<AltCommandLine("-o")>] Out of dir: string
    | [<AltCommandLine("-t")>] Threads of count: int
    | [<AltCommandLine("-k")>] Keep

    interface IArgParserTemplate with
        member this.Usage =
            match this with
            | Playlist _ -> "path of the playlist listing the segment urls"
            | Out _ -> "directory the .mp4 goes into (default: ./mp4)"
            | Threads _ -> "how many segments to fetch at once (default: 4)"
            | Keep -> "keep the segments and the playlist copy afterwards"

type Status =
    | Downloaded
    | Failed of error: string

type DownloadResult = {
    Index: int
    Url: string
    File: string
    Status: Status
}

// ---------- helpers ----------

let http = new HttpClient()

let isUrl (line: string) =
    match Uri.TryCreate(line.Trim(), UriKind.Absolute) with
    | true, uri -> uri.Scheme = "http" || uri.Scheme = "https"
    | _ -> false

/// Fetches one url into dir/segment_<i>.ts. Never throws: failures come back as Failed.
let download (dir: string) (i: int) (url: string) =
    async {
        let target = Path.Combine(dir, sprintf "segment_%d.ts" i)

        try
            let! bytes = http.GetByteArrayAsync(url) |> Async.AwaitTask
            File.WriteAllBytes(target, bytes)

            return {
                Index = i
                Url = url
                File = target
                Status = Downloaded
            }
        with e ->
            return {
                Index = i
                Url = url
                File = target
                Status = Failed e.Message
            }
    }

/// Runs a batch of (index, url) pairs, keeping a single "x/y downloaded" line
/// up to date as they land, and returns the status of each.
let downloadBatch (dir: string) (threads: int) (items: (int * string) seq) =
    let items = Array.ofSeq items
    let total = items.Length
    let done_ = ref 0
    let sync = obj ()

    let render n =
        let pct = if total = 0 then 100 else n * 100 / total
        printf "\r%d/%d downloaded (%d%%)" n total pct
        Console.Out.Flush()

    // count and redraw under one lock, or concurrent finishes print out of order
    let bump () =
        lock sync (fun () ->
            done_.Value <- done_.Value + 1
            render done_.Value)

    render 0

    let results =
        [
            for i, url in items ->
                async {
                    let! r = download dir i url

                    match r.Status with
                    | Downloaded -> bump ()
                    | Failed _ -> ()

                    return r
                }
        ]
        |> fun tasks ->
            Async.Parallel(tasks, maxDegreeOfParallelism = max 1 threads)
        |> Async.RunSynchronously

    printfn ""
    results

/// The failed ones, paired with their error so callers don't re-match.
let failures (results: DownloadResult[]) =
    results
    |> Array.choose (fun r ->
        match r.Status with
        | Failed e -> Some(r, e)
        | Downloaded -> None)

let ok (results: DownloadResult[]) =
    results |> Array.filter (fun r -> r.Status = Downloaded)

/// Swaps every downloaded url for its local file name, leaving other lines alone.
let replaceUrlWithDownloadedFiles
    (urlFileMap: Collections.Generic.IDictionary<string, string>)
    (lines: string[])
    =
    lines
    |> Array.map (fun line ->
        let trimmed = line.Trim()

        if isUrl trimmed && urlFileMap.ContainsKey trimmed then
            urlFileMap.[trimmed]
        else
            line)

/// Every playlist entry that should be a file in dir, as a full path.
let localRefs (dir: string) (lines: string[]) =
    lines
    |> Array.map (fun l -> l.Trim())
    |> Array.filter (fun t -> t <> "" && not (t.StartsWith "#"))
    |> Array.map (fun t -> Path.Combine(dir, t))

/// The ones of those that aren't on disk.
let missingRefs (dir: string) (lines: string[]) =
    localRefs dir lines |> Array.filter (File.Exists >> not)

let elapsed (sw: Stopwatch) =
    let t = sw.Elapsed

    if t.TotalMinutes >= 1.0 then
        sprintf "%dm %02ds" (int t.TotalMinutes) t.Seconds
    else
        sprintf "%.1fs" t.TotalSeconds

let run exe (args: string list) =
    let psi = ProcessStartInfo(exe)

    for a in args do
        psi.ArgumentList.Add a

    psi.UseShellExecute <- false
    use p = Process.Start psi
    p.WaitForExit()
    p.ExitCode

let m3u8ToMp4 (m3u8Playlist: string) (outFile: string) =
    run "ffmpeg" [
        "-hide_banner"
        "-loglevel"
        "warning"
        "-stats"
        "-y"
        "-protocol_whitelist"
        "file,crypto,data"
        "-i"
        m3u8Playlist
        "-map"
        "0:v:0"
        "-map"
        "0:a:0"
        "-c"
        "copy"
        "-bsf:a"
        "aac_adtstoasc"
        "-movflags"
        "+faststart"
        outFile
    ]

// ---------- flow ----------

let clock = Stopwatch.StartNew()

let cli =
    ArgumentParser
        .Create<Args>(programName = "urls.fsx", errorHandler = ProcessExiter())
        .ParseCommandLine(Array.skip 1 fsi.CommandLineArgs)

let m3u8 = Path.GetFullPath(cli.GetResult Playlist)

// segments land next to the input file; the .mp4 goes somewhere else
let outDir = Path.GetDirectoryName m3u8

// relative to wherever the script is run from
let mp4Dir =
    cli.TryGetResult Out |> Option.defaultValue "mp4" |> Path.GetFullPath

let threads = cli.GetResult(Threads, defaultValue = 4)

// everything downstream edits this copy, so the original playlist survives
let workM3u8 =
    Path.Combine(outDir, Path.GetFileNameWithoutExtension m3u8 + "-local.m3u8")

File.Copy(m3u8, workM3u8, true)

let m3u8Lines = File.ReadAllLines m3u8

// key = position among the urls, 1-based; it decides the file name
let urlMap =
    m3u8Lines
    |> Array.map (fun l -> l.Trim())
    |> Array.filter isUrl
    |> Array.mapi (fun i url -> i + 1, url)
    |> dict

printfn "found %d segments in %s" urlMap.Count (Path.GetFileName m3u8)

let firstPass =
    downloadBatch outDir threads [ for KeyValue(i, url) in urlMap -> i, url ]

let failedOnce = failures firstPass

// one retry, only for what failed
let retryPass =
    if failedOnce.Length = 0 then
        [||]
    else
        printfn ""
        printfn "retrying %d failed download(s)..." failedOnce.Length

        downloadBatch outDir threads [
            for r, _ in failedOnce -> r.Index, r.Url
        ]

let stillMissing = failures retryPass

// incomplete content is not worth converting, so stop and exit here
if stillMissing.Length > 0 then
    printfn ""
    printfn "!! still missing after retry, nothing was converted:"

    for r, error in stillMissing do
        printfn "!!   %d %s (%s)" r.Index r.Url error

    printfn "gave up after %s" (elapsed clock)
    exit 1

// everything is here by now, so point the playlist at the local files
let urlFileMap =
    Array.append (ok firstPass) (ok retryPass)
    |> Array.map (fun r -> r.Url, Path.GetFileName r.File)
    |> dict

let updatedM3u8 = replaceUrlWithDownloadedFiles urlFileMap m3u8Lines

File.WriteAllLines(workM3u8, updatedM3u8)

printfn
    "wrote %s with %d local file name(s)"
    (Path.GetFileName workM3u8)
    urlFileMap.Count

// ffmpeg aborts on a dead reference, so make sure there are none left
let deadRefs = missingRefs outDir updatedM3u8

if deadRefs.Length > 0 then
    printfn ""

    printfn
        "!! %d playlist entry(s) point at files that aren't here:"
        deadRefs.Length

    for d in deadRefs do
        printfn "!!   %s" d

    printfn "gave up after %s" (elapsed clock)
    exit 1

Directory.CreateDirectory mp4Dir |> ignore

// named after the folder the segments live in
let outFile = Path.Combine(mp4Dir, Path.GetFileName outDir + ".mp4")

printfn ""
printfn "== %s -> %s" (Path.GetFileName workM3u8) outFile

let ffmpegExitCode = m3u8ToMp4 workM3u8 outFile

if ffmpegExitCode <> 0 then
    printfn "!! ffmpeg exited with %d" ffmpegExitCode
    exit ffmpegExitCode

let info = FileInfo outFile
printfn ""
printfn "%s  %.1f MiB" outFile (float info.Length / 1024.0 / 1024.0)

// the mp4 has the content now, the segments and the copy are throwaway
let leftovers =
    Array.append (localRefs outDir updatedM3u8) [| workM3u8 |]
    |> Array.filter File.Exists

if cli.Contains Keep then
    printfn "kept %d file(s) in %s" leftovers.Length outDir
else
    for f in leftovers do
        File.Delete f

    printfn "cleaned up %d file(s) in %s" leftovers.Length outDir

printfn "done in %s" (elapsed clock)
