// StruKture Lyrics - a lyric visualizer for Notch, read from StruKture's lyrics CSV.
//
// 1. In StruKture: LYRICS > CSV WORDS writes "<song> words.csv" into the song folder's Lyric Visualizer, with this file
//    beside it (and StruKture Lyrics Scene.js, which builds a ready scene; this one only writes into Text nodes of yours).
// 2. In Notch Builder: drag "<song> words.csv" and this file into the Resources panel. In the Nodegraph add a
//    Javascript Node (Scripting > Javascript Node) and set its Javascript File to this script. LYRICS_CSV below is
//    already the CSV's name when StruKture wrote this file.
// 3. Add Text nodes named LYRIC LINE, LYRIC WORD, LYRIC NEXT and LYRIC LIVE - any of them; a missing one is skipped. View > Log
//    Window shows what the script read.
// 4. Make the composition as long as the song: select its Root, Edit > Node/Composition Settings, Composition Time
//    (MM:SS:FF). A new composition is 30 s long and the layer's time stops there; the Log says when it is shorter
//    than the lyrics, and what to type.
//
// Every frame it reads the layer's time as song seconds - the clock the StruKture Link node follows (NOTCH BRIDGE >
// TEST LIVE), so the words land where they are sung - and writes LYRIC LINE (the line being sung, or with
// LINE_MODE "sofar" the line up to the word being sung), LYRIC WORD (the word sounding now) and LYRIC NEXT (the line
// after it). A line shows PREROLL seconds before its first word and stays HOLD seconds after its last, unless the
// next line is due. LYRIC LIVE shows the line only while it is sung - from the moment its first word starts until its
// last word ends, nothing before or after - for concerts and lyric videos [0.48.1]. Optionally it sets three exposed properties (their unique ids in EXPOSED) to the word's
// progress 0-1, the line's progress 0-1 and 1 while a word sounds, for animating the text.
// Export the CSV again and the script reads it again within RELOAD_EVERY seconds.
// Notch's Javascript engine is ES5: var and function only.

var LYRICS_CSV = "song words.csv";       // the Resources name of StruKture's "<song> words.csv"
var OFFSET = 0;                           // seconds added to the layer time (match the StruKture Link node's offset)
var LINE_MODE = "line";                   // "line": the whole line - "sofar": the line up to the word being sung
var PREROLL = 1.0;                        // a line shows this long before its first word
var HOLD = 1.0;                           // ... and stays this long after its last word
var NODES = { line: "LYRIC LINE", word: "LYRIC WORD", next: "LYRIC NEXT", live: "LYRIC LIVE" };
var TEXT_PROPERTY = "Attributes.Text String";
var EXPOSED = { wordProgress: "", lineProgress: "", sung: "" };   // unique ids of exposed float properties, or ""
var RELOAD_EVERY = 2;                     // seconds between re-reads of the CSV resource (0 = never)
var SONG_LENGTH_S = 0;                    // the song's length in seconds (StruKture writes it), for the length warning

// Notch hands back a new wrapper object from every API call - the same layer, node or resource is never === to itself
// across calls - so nothing here compares Notch objects: a layer is told by its name, the CSV by a loaded flag and
// its contents. And SetString returns undefined whether it wrote or not, so a write is read back (measured in Builder
// 1.0.2.30, 0.47.3).
var STKLyrics = (function () {
    var s = { words: [], lines: [], note: "", nodes: {}, missingAt: {}, last: {}, loadedAt: -1e9, signature: "", loaded: false,
              layerName: null, lengthChecked: "" };

    function log(msg) { if (msg !== s.note) { s.note = msg; Log("StruKture Lyrics: " + msg); } }
    function num(v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; }

    // StruKture quotes a text field only when it holds a comma, a quote or edge spaces ("breathe me in, let me be
    // your air"). A reader that splits on every comma leaves such a field in pieces, so a row wider than the header
    // is joined back together; a reader that keeps the quotes leaves them on, so a field still in its quotes with a
    // comma, a doubled quote or an edge space inside is unquoted.
    function closes(cell) {                // a field that opened with a quote ends on an odd run of quotes
        var m = /"+$/.exec(cell.slice(1));
        return !!m && m[0].length % 2 === 1;
    }
    function unquote(cell) { return cell.slice(1, cell.length - 1).replace(/""/g, "\""); }
    function repair(row, width) {
        var out = [], i, cell;
        for (i = 0; i < row.length; i++) {
            cell = String(row[i]);
            if (row.length > width && cell.charAt(0) === "\"") {
                while (!closes(cell) && i + 1 < row.length) cell += "," + row[++i];
                cell = unquote(cell);
            } else if (/^"[\s\S]*"$/.test(cell) && cell.length > 1 && /,|""|^"\s|\s"$/.test(cell)) {
                cell = unquote(cell);
            }
            out.push(cell);
        }
        return out;
    }

    // rows: the CSV as a list of rows, the header first
    function parse(rows) {
        var head, col = {}, i, r, w, words = [], lines = [], byLine = {}, ln;
        if (!rows || rows.length < 2) return null;
        head = rows[0];
        for (i = 0; i < head.length; i++) col[String(head[i]).replace(/^\uFEFF/, "").replace(/^\s+|\s+$/g, "")] = i;
        if (!("start_s" in col) || !("end_s" in col) || !("word" in col) || !("line" in col)) return null;
        for (i = 1; i < rows.length; i++) {
            r = repair(rows[i], head.length);
            if (!r || r.length < 4 || String(r[col.start_s]) === "") continue;
            w = { s: num(r[col.start_s]), e: num(r[col.end_s]), w: String(r[col.word]), line: num(r[col.line]),
                  n: "number" in col ? num(r[col.number]) : words.length + 1 };
            words.push(w);
            if (!(w.line in byLine)) {
                ln = { n: w.line, s: "line_start_s" in col ? num(r[col.line_start_s]) : w.s, e: "line_end_s" in col ? num(r[col.line_end_s]) : w.e,
                       text: "line_text" in col ? String(r[col.line_text]) : "", words: [] };
                byLine[w.line] = ln;
                lines.push(ln);
            }
            ln = byLine[w.line];
            ln.words.push(w);
            if (!("line_start_s" in col)) { ln.s = Math.min(ln.s, w.s); ln.e = Math.max(ln.e, w.e); }
            if (!("line_text" in col)) ln.text = ln.text ? ln.text + " " + w.w : w.w;
        }
        words.sort(function (a, b) { return a.s - b.s; });
        lines.sort(function (a, b) { return a.s - b.s; });
        return { words: words, lines: lines };
    }

    // The lyrics at song second t: the line on show, the line being sung (its first word started, its last not ended),
    // the word sounding, the line so far, the next line, progress.
    function at(t, words, lines) {
        var i, L = null, W = null, li = -1, sofar = [], nextLine = null, st, live;
        for (i = 0; i < lines.length; i++) if (lines[i].s <= t && t < lines[i].e) { L = lines[i]; li = i; }
        live = L;
        if (!L) {
            for (i = 0; i < lines.length; i++) if (lines[i].s > t) break;
            if (i < lines.length && t >= lines[i].s - PREROLL) { L = lines[i]; li = i; }
            else if (i > 0 && t < lines[i - 1].e + HOLD) { L = lines[i - 1]; li = i - 1; }
            else nextLine = i < lines.length ? lines[i] : null;
        }
        for (i = 0; i < words.length && words[i].s <= t; i++) if (t < words[i].e) W = words[i];
        if (L) {
            for (i = 0; i < L.words.length; i++) if (L.words[i].s <= t) sofar.push(L.words[i].w);
            nextLine = li + 1 < lines.length ? lines[li + 1] : null;
        }
        st = {
            line: L ? L.n : 0, word: W ? W.n : 0,
            lineText: L ? L.text : "", soFar: sofar.join(" "), wordText: W ? W.w : "", nextText: nextLine ? nextLine.text : "",
            liveText: live ? live.text : "",
            wordProgress: W && W.e > W.s ? Math.min(1, Math.max(0, (t - W.s) / (W.e - W.s))) : 0,
            lineProgress: L && L.e > L.s ? Math.min(1, Math.max(0, (t - L.s) / (L.e - L.s))) : 0,
            sung: W ? 1 : 0
        };
        return st;
    }

    // nothing to show, and the next read parses whatever comes, even the same rows again
    function forget() { s.words = []; s.lines = []; s.loaded = false; s.signature = ""; }

    function load(force) {
        var res, rows, parsed, sig;
        res = Document.FindResourceByName(LYRICS_CSV);
        if (!res) { log("no resource named \"" + LYRICS_CSV + "\" - drag StruKture's words CSV into Resources and set LYRICS_CSV"); forget(); return; }
        if (s.loaded && !force) { try { res.ReloadResource(); } catch (e) { } }   // a re-exported CSV
        rows = res.GetCSVFileContents2D();
        sig = rows ? rows.length + ":" + (rows.length > 1 ? rows[rows.length - 1].join("|") : "") + ":" + (rows.length > 1 ? rows[1].join("|") : "") : "";
        if (s.loaded && sig === s.signature) return;
        parsed = parse(rows);
        if (!parsed) { log("\"" + LYRICS_CSV + "\" is not StruKture's words CSV (no line, word, start_s, end_s columns)"); forget(); return; }
        s.loaded = true; s.signature = sig; s.words = parsed.words; s.lines = parsed.lines; s.last = {}; s.lengthChecked = "";
        log(parsed.words.length + " words in " + parsed.lines.length + " lines from \"" + LYRICS_CSV + "\"");
    }

    function pad2(n) { return (n < 10 ? "0" : "") + n; }
    function mss(sec) { var t = Math.round(sec), m = Math.floor(t / 60); return m + ":" + pad2(t - m * 60); }
    function compositionTime(sec) { var t = Math.ceil(sec), m = Math.floor(t / 60); return pad2(m) + ":" + pad2(t - m * 60) + ":00"; }

    // Builder's new composition is 30 s long; LocalTime never passes its end, so lyrics after it never show. Said once
    // per layer, length and CSV, with what to type into Composition Time (MM:SS:FF).
    function checkLength(layer) {
        var length, last, key, msg;
        if (!layer || !s.lines.length) return;
        length = (layer.GetEndTime() - layer.GetStartTime()) / 6000;
        last = s.lines[s.lines.length - 1].e;
        key = s.layerName + "|" + length + "|" + s.signature;
        if (key === s.lengthChecked) return;
        s.lengthChecked = key;
        if (length >= last + HOLD) return;
        msg = "the composition is " + mss(length) + " long but the lyrics run to " + mss(last) + " - select the composition's Root, " +
              "Edit > Node/Composition Settings, set Composition Time to at least " + compositionTime(last + HOLD);
        if (SONG_LENGTH_S > last + HOLD) msg += " (the whole song: " + compositionTime(SONG_LENGTH_S) + ")";
        Log("StruKture Lyrics: " + msg);
    }

    // A Text node by name, kept between frames; looked for again when its text cannot be read back (a node deleted or
    // renamed - SetString itself returns undefined whatever happens), and when it is missing, once a second.
    function wrote(n, value) { n.SetString(TEXT_PROPERTY, cp1252(value)); return n.GetString(TEXT_PROPERTY) !== undefined; }

    // A Text node draws each byte of its text as Windows-1252, and SetString keeps only the low byte of each character
    // (measured in Builder 1.0.2.30 [0.48.0]): so the lyrics go in as cp1252 - an em dash as 0x97, a right single quote
    // as 0x92, the euro sign as 0x80 - and a character cp1252 lacks (CJK, emoji) as "?", never as a box.
    var CP1252 = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88,
                   0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93,
                   0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
                   0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };
    function cp1252(value) {
        var out = "", i, c, b;
        if (/^[ -~]*$/.test(value)) return value;
        for (i = 0; i < value.length; i++) {
            c = value.charCodeAt(i);
            if (c < 0x80 || (c >= 0xA0 && c <= 0xFF)) out += value.charAt(i);
            else if ((b = CP1252[c]) !== undefined) out += String.fromCharCode(b);
            else { out += "?"; if (c >= 0xD800 && c <= 0xDBFF) i++; }   // a pair (an emoji) is one character
        }
        return out;
    }
    function text(layer, key, value) {
        var name = NODES[key], n, wall;
        if (!name || s.last[key] === value) return;
        n = s.nodes[name];
        if (!n) {
            wall = Date.now() / 1000;
            if (s.missingAt[name] && wall - s.missingAt[name] < 1) return;
            n = layer.FindNode(name);
            if (!n) { s.missingAt[name] = wall; return; }
            s.nodes[name] = n; s.missingAt[name] = 0;
        }
        if (!wrote(n, value)) {
            s.nodes[name] = null;
            n = layer.FindNode(name);
            if (!n || !wrote(n, value)) return;
            s.nodes[name] = n;
        }
        s.last[key] = value;
    }
    function exposed(key, value) {
        if (EXPOSED[key]) Document.SetExposedPropertyValue(EXPOSED[key], value);
    }

    function update() {
        var ctx = UpdateContext, layer = ctx.Layer, wall = Date.now() / 1000, st, name;
        if (RELOAD_EVERY > 0 ? wall - s.loadedAt >= RELOAD_EVERY : s.loadedAt < 0) { s.loadedAt = wall; load(false); }
        name = layer ? String(layer.GetName()) : "";
        if (name !== s.layerName) { s.layerName = name; s.nodes = {}; s.missingAt = {}; s.last = {}; s.lengthChecked = ""; }
        checkLength(layer);
        st = at(ctx.LocalTime + OFFSET, s.words, s.lines);
        text(layer, "line", LINE_MODE === "sofar" ? st.soFar : st.lineText);
        text(layer, "word", st.wordText);
        text(layer, "next", st.nextText);
        text(layer, "live", st.liveText);
        exposed("wordProgress", st.wordProgress);
        exposed("lineProgress", st.lineProgress);
        exposed("sung", st.sung);
        s.state = st;
        return st;
    }

    return { update: update, at: at, parse: parse, repair: repair, load: load, state: s };
})();

function Init() { STKLyrics.load(true); }
function Update() { STKLyrics.update(); }
