// StruKture Link - the live code. The bridge serves this file to the "StruKture Link" node in Notch (whose own
// script is the small loader "StruKture Link.js"), so updates reach every project without re-importing.
// Notch's Javascript engine is ES5: var and function only.
//
// - plays StruKture's KEYFRAMES lanes onto the composition's nodes (lane "Node › Property [lo..hi]") as runtime
//   values (SetEnvelopeValue: never saved into the project). Notch plays keyframes over runtime values, so test on
//   a project without baked keys on those properties, then bake into a copy;
// - locks the composition's time to StruKture's playhead: while StruKture plays, the time is SET every frame from a
//   local clock that runs on the wall clock and is steered gently (at most cfg.maxSlew faster or slower) towards
//   StruKture's position, so frames are evenly spaced and never jump; a seek, a pause or a song change jumps;
// - reports to the bridge once a second (lanes applied, missing nodes, frame rate, sync error);
// - TEST LIVE off in StruKture ("live": false in the transport): lets go - Notch plays on its own, no lane applied;
// - while Notch is paused (no frames, so no Update and no NFetch answers) reads the playhead from a Timer with a
//   blocking HTTPGet, a few times a second; a refused read blocks Notch for two seconds on Windows, so failed reads
//   wait longer each time (2, 4, 8, 16 s) and stop after cfg.maxFails until Notch plays again.

var STKLink = (function () {
    var cfg = { url: "http://127.0.0.1:47910", poll: 0.5, follow: true, offset: 0.0,
                transportEvery: 0.1,   // seconds between transport reads while playing (asynchronous)
                hardError: 0.25,       // a playhead further off than this is a seek: jump
                gain: 0.5,             // slew: rate = 1 + error * gain ...
                maxSlew: 0.03,         // ... at most 3 % fast or slow
                idleEvery: 0.25,       // seconds between (blocking) playhead reads while Notch is paused
                offEvery: 1.0,         // ... and while TEST LIVE is off
                maxFails: 5,           // refused reads in a row before the paused reads stop
                external: false };     // the loader's own Timer calls idle() (it starts in Init, before any frame)
    var s = { version: "", song: null, lanes: {}, bindings: [], nodes: {}, busy: false, lastPoll: -1e9,
              status: "", lastHello: -1e9, helloBusy: false, applied: 0, layer: null,
              timer: false, ticks: 0, tBusy: false, lastT: -1e9,
              clock: { playing: null, anchor: 0, at: 0, rate: 1 }, err: 0, jumps: 0, samples: 0,
              frames: 0, fpsAt: Date.now() / 1000, fps: 0, lastFrameWall: 0, maxGap: 0, heldAt: -1,
              live: null, fails: 0, nextSync: 0, lastUpdate: 0, nudged: 0 };

    function log(msg) { if (msg !== s.status) { s.status = msg; Log("StruKture Link: " + msg); } }

    // ---------------------------------------------------------------- StruKture's evaluator (strukture.eval.3)
    var EASE_HALF = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
    function clampSlope(x) { return Math.max(0, Math.min(3, x)); }
    function easeSlopes(mode) {
        if (typeof mode !== "string" || mode.indexOf("ease:") !== 0) return null;
        var p = mode.substring(5).split(",");
        if (p.length !== 2 || !EASE_HALF.test(p[0]) || !EASE_HALF.test(p[1])) return null;
        return [clampSlope(Number(p[0])), clampSlope(Number(p[1]))];
    }
    function bendTau(mode) {
        if (typeof mode !== "string" || mode.indexOf("bend:") !== 0) return NaN;
        var tau = Number(mode.substring(5));
        if (!isFinite(tau)) return NaN;
        tau = Math.max(-1, Math.min(1, tau));
        return Math.abs(tau) < 5e-4 ? NaN : tau;
    }
    function segment(k0, k1, b) {
        var mode = (k0.length > 2 && k0[2]) ? k0[2] : "smooth";
        if (mode === "stepped") return k0[1];
        var t = (b - k0[0]) / Math.max(1e-6, k1[0] - k0[0]), p = t, tau, e;
        if (mode === "smooth") p = t * t * (3 - 2 * t);
        else if (mode === "easein") p = t * t * t;
        else if (mode === "easeout") p = 1 - Math.pow(1 - t, 3);
        else if (mode !== "linear") {
            tau = bendTau(mode);
            if (!isNaN(tau)) p = tau > 0 ? (1 - tau) * t + tau * (1 - Math.pow(1 - t, 3)) : (1 + tau) * t - tau * (t * t * t);
            else { e = easeSlopes(mode); if (e) p = t * t * (3 - 2 * t) + e[0] * (t * (1 - t) * (1 - t)) + e[1] * (t * t * (t - 1)); }
        }
        return k0[1] + (k1[1] - k0[1]) * p;
    }
    function sample(keys, b) {
        var n = keys.length, lo, hi, mid;
        if (!n) return 0;
        if (b <= keys[0][0]) return keys[0][1];
        if (!(b <= keys[n - 1][0])) return keys[n - 1][1];
        lo = 1; hi = n - 1;
        while (lo < hi) { mid = (lo + hi) >> 1; if (b <= keys[mid][0]) hi = mid; else lo = mid + 1; }
        return segment(keys[lo - 1], keys[lo], b);
    }
    function beatOf(song, sec) {
        var map = song.tempoMap, beat = 0, i, end;
        if (!map || !map.length) return sec / song.beatDur;
        for (i = 0; i < map.length; i++) {
            end = (i + 1 < map.length) ? map[i + 1].start : Infinity;
            if (sec < end) return beat + (sec - map[i].start) * map[i].bpm / 60;
            beat += (end - map[i].start) * map[i].bpm / 60;
        }
        return beat;
    }

    // ---------------------------------------------------------------- lanes
    function onLanes(r) {
        s.busy = false;
        var body, lanes = {}, i;
        try {
            if (!r.ok) { log("the bridge answered " + r.status + " (is StruKture running?)"); return; }
            body = r.json();
        } catch (e) { log("bridge unreachable: start the StruKture Notch Bridge"); return; }
        if (body.unchanged) return;
        for (i = 0; i < body.lanes.length; i++) lanes[body.lanes[i].id] = body.lanes[i].keys;
        s.song = body.song; s.lanes = lanes; s.bindings = body.bindings; s.version = body.version; s.nodes = {};
        log(body.bindings.length + " lane(s) from \"" + body.song.name + "\"");
    }
    function node(layer, name) {
        if (!(name in s.nodes)) s.nodes[name] = layer.FindNode(name) || null;
        return s.nodes[name];
    }
    function apply(layer, seconds) {
        var i, b, keys, n, v, applied = 0, beat;
        if (!s.song || !layer) return 0;
        beat = beatOf(s.song, seconds + cfg.offset);
        for (i = 0; i < s.bindings.length; i++) {
            b = s.bindings[i];
            keys = s.lanes[b.laneId];
            if (!keys || !keys.length) continue;
            n = node(layer, b.node);
            if (!n) continue;
            v = b.lo + sample(keys, beat) * (b.hi - b.lo);
            if (b.integer && b.group) {
                v = Math.round(v);
                if (b.last !== v) { n.SetInt(b.group + "." + b.property, v); b.last = v; }
            } else {
                n.SetEnvelopeValue(b.property, v);
            }
            applied++;
        }
        return applied;
    }

    // ---------------------------------------------------------------- StruKture's playhead
    // A jump onto the composition's very end sets off Notch's end behaviour (it looped back to 0 and played on,
    // measured): jumps stop a millisecond short of the end.
    function jump(seconds) {
        var end = s.layer ? s.layer.GetEndTime() / 6000 : Infinity;
        JumpGlobalTime(Math.max(0, Math.min(seconds, end - 0.001)));
    }
    function clockAt(wall) {
        var c = s.clock;
        return c.playing ? c.anchor + (wall - c.at) * c.rate : c.anchor;
    }
    // TEST LIVE off in StruKture: Notch is its own again - its playback as it is, the lanes no longer applied (Notch
    // drops a SetEnvelopeValue that is not set again on the next frame). The next reading with TEST LIVE on jumps.
    function release() {
        if (s.live === false) return;
        s.live = false; s.clock.playing = null; s.applied = 0; s.err = 0;
        log("TEST LIVE is off in StruKture: Notch plays on its own");
    }
    // one transport reading: tr.positionSec was StruKture's position at wall second tr.wallSec
    function steer(tr) {
        var c = s.clock, wall = Date.now() / 1000, at = (typeof tr.wallSec === "number") ? tr.wallSec : wall, predicted, err, now;
        if (tr.live === false) { release(); return; }
        if (s.live !== true) { s.live = true; log("following StruKture"); }
        s.samples++;
        if (tr.playing !== c.playing) {                      // play / pause: jump to StruKture
            c.playing = tr.playing; c.anchor = tr.positionSec + (tr.playing ? wall - at : 0); c.at = wall; c.rate = 1;
            SetPausePlayback(!tr.playing);
            if (tr.playing) s.nudged = wall;                 // idle() presses play again only if no frame comes for 1 s
            jump(c.anchor - cfg.offset); s.jumps++;
            if (!tr.playing) { s.heldAt = c.anchor; s.applied = apply(s.layer, c.anchor - cfg.offset); }
            return;
        }
        if (!tr.playing) {                                   // paused: follow a seek
            if (Math.abs(tr.positionSec - c.anchor) > 0.0005) {
                c.anchor = tr.positionSec; c.at = wall;
                jump(c.anchor - cfg.offset); s.jumps++; s.heldAt = c.anchor;
                s.applied = apply(s.layer, c.anchor - cfg.offset);
            }
            return;
        }
        predicted = c.anchor + (at - c.at) * c.rate;
        err = tr.positionSec - predicted;
        s.err = err;
        now = clockAt(wall);
        if (Math.abs(err) > cfg.hardError) {                 // a seek while playing
            c.anchor = tr.positionSec + (wall - at); c.at = wall; c.rate = 1; s.jumps++;
            return;
        }
        c.anchor = now; c.at = wall;                         // continue from where the clock is now ...
        c.rate = 1 + Math.max(-cfg.maxSlew, Math.min(cfg.maxSlew, err * cfg.gain));   // ... and lean towards StruKture
    }
    function onTransport(r) {
        s.tBusy = false;
        var tr;
        try { if (!r.ok) return; tr = r.json(); } catch (e) { return; }
        if (tr && typeof tr.positionSec === "number") { s.fails = 0; steer(tr); }
    }
    // Builder stops calling Update() while its playback is paused, and an NFetch answer only arrives on a frame
    // update, so while paused the transport is read by a Timer with a synchronous HTTPGet (never while Notch plays:
    // a blocking read would hitch the frames).
    function idle() {
        s.ticks++;
        var wall = Date.now() / 1000, tr = null;
        if (wall - s.lastUpdate < 0.5) return;                 // Notch is playing: update() reads without blocking
        if (s.live === true && s.clock.playing) {
            // StruKture plays but Notch's frames stopped (paused in Builder): StruKture leads
            if (wall - s.nudged >= 1) { s.nudged = wall; SetPausePlayback(false); }
            return;
        }
        if (wall < s.nextSync || s.fails >= cfg.maxFails) return;
        try { tr = JSON.parse(HTTPGet(cfg.url + "/notch/transport")); } catch (e) { tr = null; }
        if (!tr || typeof tr.positionSec !== "number") {
            s.fails++;
            s.nextSync = wall + Math.min(30, Math.pow(2, s.fails));
            log(s.fails >= cfg.maxFails ? "StruKture does not answer - press play in Notch to look for it again"
                                         : "StruKture does not answer (" + s.fails + ")");
            return;
        }
        s.fails = 0;
        s.nextSync = wall + (tr.live === false ? cfg.offEvery : cfg.idleEvery);
        steer(tr);
    }

    // ---------------------------------------------------------------- heartbeat
    function onHello(r) { s.helloBusy = false; }
    function hello(layer, wall) {
        var missing = [], i;
        for (i = 0; i < s.bindings.length; i++) if (!node(layer, s.bindings[i].node)) missing.push(s.bindings[i].node);
        s.helloBusy = true;
        NFetch(cfg.url + "/notch/hello?c=" + encodeURIComponent(layer.GetName()) + "&t=" + UpdateContext.LocalTime.toFixed(3) +
               "&applied=" + s.applied + "&missing=" + encodeURIComponent(missing.join("|")) + "&v=" + s.version +
               "&jumps=" + s.jumps + "&err=" + (s.err * 1000).toFixed(1) + "&rate=" + s.clock.rate.toFixed(4) +
               "&fps=" + s.fps.toFixed(1) + "&gap=" + (s.maxGap * 1000).toFixed(0) + "&samples=" + s.samples +
               "&ticks=" + s.ticks + "&playing=" + (s.clock.playing ? 1 : 0) + "&notch=" + GetNotchVersion().join("."),
               { method: "GET" }, onHello);
        s.maxGap = 0;
    }

    // ---------------------------------------------------------------- every frame (while Notch plays)
    function update() {
        var ctx = UpdateContext, wall = Date.now() / 1000, t;
        s.layer = ctx.Layer;
        s.lastUpdate = wall;
        s.frames++;
        if (s.lastFrameWall) s.maxGap = Math.max(s.maxGap, wall - s.lastFrameWall);
        s.lastFrameWall = wall;
        if (wall - s.fpsAt >= 1.0) { s.fps = s.frames / (wall - s.fpsAt); s.frames = 0; s.fpsAt = wall; }
        if (!s.busy && wall - s.lastPoll >= cfg.poll) {
            s.busy = true; s.lastPoll = wall;
            NFetch(cfg.url + "/notch/lanes?v=" + s.version, { method: "GET" }, onLanes);
        }
        if (cfg.follow) {
            if (!s.timer && !cfg.external) {
                s.timer = true;
                try { CancelTimer("StruKtureLinkTransport"); } catch (e) { }
                Timer(0.1, idle, "StruKtureLinkTransport", true);
            }
            if (!s.tBusy && wall - s.lastT >= (s.live === false ? cfg.offEvery : cfg.transportEvery)) {
                s.tBusy = true; s.lastT = wall;
                NFetch(cfg.url + "/notch/transport", { method: "GET" }, onTransport);
            }
            if (s.live === false) {
                s.applied = 0;                                  // TEST LIVE off: Notch is its own
            } else if (s.clock.playing === false) {
                // StruKture is paused but Notch plays (its end behaviour, or play pressed in Notch): StruKture leads
                SetPausePlayback(true);
                jump(s.clock.anchor - cfg.offset);
                s.applied = apply(ctx.Layer, s.clock.anchor - cfg.offset);
            } else if (s.clock.playing) {
                // the frame shows StruKture's moment. Assigning UpdateContext.GlobalTime was ignored in Builder
                // (measured: the composition kept its own fixed 1/30 s step at 15 fps, i.e. half speed); a jump moves it.
                t = clockAt(wall) - cfg.offset;
                jump(t);
                s.applied = apply(ctx.Layer, t);
            } else {
                s.applied = apply(ctx.Layer, ctx.LocalTime);
            }
        } else {
            s.applied = apply(ctx.Layer, ctx.LocalTime);
        }
        if (!s.helloBusy && wall - s.lastHello >= 1.0) { s.lastHello = wall; try { hello(ctx.Layer, wall); } catch (e) { } }
    }

    return { update: update, idle: idle, cfg: cfg, state: s, sample: sample };
})();
