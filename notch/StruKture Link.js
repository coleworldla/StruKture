// StruKture Link - the Notch side of StruKture's NOTCH BRIDGE.
//
// Drag this file into your composition's Nodegraph (it becomes a Javascript node) and name the node
// "StruKture Link". In StruKture, switch on NOTCH BRIDGE > TEST LIVE. Then lanes named "Node › Property [lo..hi]"
// drive those properties live, and this composition follows StruKture's play / pause / seek, so you can test your
// keyframes against the music before you bake them. BAKE and RENDER work on a COPY of the project, in which
// this node is switched off.
//
// This file is only a loader: it fetches the live code from StruKture, so StruKture can be updated without
// touching your project. Without StruKture it does nothing.
// Notch's Javascript engine is ES5: var and function only.

var STK_BRIDGE = "http://127.0.0.1:47910";

var __stk = { busy: false, last: -1e9, code: "", note: "", lastUpdate: 0, fails: 0, nextSync: 0 };

function __stkNote(msg) { if (msg !== __stk.note) { __stk.note = msg; Log("StruKture Link: " + msg); } }

function __stkRun(code) {
    if (!code || code === __stk.code) return;
    try {
        (0, eval)(code);
        STKLink.cfg.url = STK_BRIDGE;
        STKLink.cfg.external = true;                       // this loader's Timer drives the link while Notch is paused
        __stk.code = code;
        __stkNote("connected to StruKture");
    } catch (e) { __stkNote("could not run StruKture's link code: " + e); }
}

// while Notch plays: the code fetched without blocking, every 5 s (every second until there is some)
function __stkLoad() {
    __stk.busy = true;
    __stk.last = Date.now() / 1000;
    NFetch(STK_BRIDGE + "/notch/link.js", { method: "GET" }, function (r) {
        __stk.busy = false;
        var code;
        try {
            if (!r.ok) { __stkNote("StruKture answered " + r.status); return; }
            code = r.text();
        } catch (e) { __stkNote("waiting for StruKture (NOTCH BRIDGE) at " + STK_BRIDGE); return; }
        __stk.fails = 0;
        __stkRun(code);
    });
}

// while Notch is paused there are no frames, so no Update() and no NFetch answers: this Timer (started in Init, so
// a project opened paused links too) reads with a blocking HTTPGet. A read of a port nobody listens on blocks Notch
// for two seconds on Windows, so a failed one waits longer each time (2, 4, 8, 16 s) and stops after five until
// Notch plays again.
function __stkIdle() {
    var now = Date.now() / 1000, code = null;
    if (now - __stk.lastUpdate < 0.5) return;               // Notch plays: Update() does the work
    if (!__stk.code) {
        if (__stk.fails >= 5 || now < __stk.nextSync) return;
        try { code = HTTPGet(STK_BRIDGE + "/notch/link.js"); } catch (e) { code = null; }
        if (!code || code.charAt(0) === "{") {             // nobody listening, or StruKture without the code yet
            __stk.fails++;
            __stk.nextSync = now + Math.min(30, Math.pow(2, __stk.fails));
            __stkNote("waiting for StruKture (NOTCH BRIDGE) at " + STK_BRIDGE);
            return;
        }
        __stk.fails = 0;
        __stkRun(code);
    }
    if (__stk.code && typeof STKLink !== "undefined" && STKLink.idle) {
        try { STKLink.idle(); } catch (e) { __stkNote("error: " + e); }
    }
}

function Init() {
    try { CancelTimer("StruKtureLinkIdle"); } catch (e) { }
    Timer(0.1, __stkIdle, "StruKtureLinkIdle", true);
}

function Update() {
    var now = Date.now() / 1000;
    __stk.lastUpdate = now;
    if (!__stk.busy && now - __stk.last >= (__stk.code ? 5 : 1)) __stkLoad();
    if (__stk.code && typeof STKLink !== "undefined") {
        try { STKLink.update(); } catch (e) { __stkNote("error: " + e); }
    }
}
