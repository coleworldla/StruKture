// StruKture OSC - makes a Notch receiver (an OSC Modifier) for every OSC message a StruKture show sends to Notch.
//
// "<show> OSC.dfx", which StruKture's NOTCH BRIDGE > CREATE NOTCH PROJECT writes, already holds this script: open it,
// save it once, and connect the receivers to whatever they should drive. In a Notch project of your own:
//
// 1. Drag "StruKture OSC list.csv" (written beside this file) into Resources.
// 2. Drag this file into the composition's Nodegraph: it becomes a Javascript node and makes the receivers.
// 3. In Project Settings > OSC switch Enabled on and set the Receiver Port to the one StruKture sends to. Save.
//
// Export again from StruKture and the open project follows within a few seconds; a closed one when it is next opened.
// On a computer that can't see StruKture's file, delete the old list from Resources and drag the new one in.
//
// New messages get a receiver. A message whose address or range changed is updated on the receiver it has, so what you
// connected stays connected. One StruKture no longer sends is marked "(not sent)" - nothing is ever deleted. A receiver
// you delete stays deleted, and a name or a scale you change stays yours. An OSC Modifier of your own at one of the
// addresses is taken for that message's receiver; those at other addresses are not touched. This node's name says which
// list it has applied: leave the number at its end.
//
// What it does, and anything that goes wrong, is in Notch's Log (View > Log Window). Notch's engine is ES5.
// Part of StruKture (MIT, see LICENSE).

var OSC_LIST = "StruKture OSC list.csv";  // the Resources name of StruKture's list
var OSC_LIST_FILE = "";                   // its full path: read again when the file changes ("" = never)
var METERS = "auto";                      // a labelled bar for each message, under one Null: true, false, or "auto" -
                                          // only in the project StruKture makes, not in one of your own
var RELOAD_EVERY = 2;                     // seconds between looks at the file's date (0 = never)

// Notch hands back a new wrapper object from every API call, so nothing here compares Notch objects. SetFloat and
// SetString return undefined whether they wrote or not, and only SetInt says true.
var STKOsc = (function () {
    var MODIFIER = "Modifiers::OSC Modifier", NODE_NAME = "StruKture OSC list ", NEW = "(new)", GONE = "(not sent) ";
    var METERS_NAME = "STRUKTURE METERS", METER = "METER ";
    var A_ADDRESS = "Attributes.OSC Address", A_SCALE = "Attributes.Scale", A_OFFSET = "Attributes.Offset", A_OP = "Attributes.Operation";
    var MULTIPLY = 2, REPLACE = 3;        // Operation: 0 Add, 1 Subtract, 2 Multiply, 3 Replace (measured, 1.0.2.40)
    var PER_STEP = 6;                     // messages made per frame, so a big show does not freeze Notch
    var READS = 4;                        // looks that read the list after Notch was asked to load it again
    var LAYOUT = { row: 60, col: 260, meterCol: 760, rows: 24, below: 260, gap: 60 };
    // the meters in the scene's units: the camera of a new Orbit Camera sees about 35 x 20 at the origin (measured)
    var VIEW = { width: 33, height: 18, rowH: 1, colW: 18, label: 12, bar: 5, text: 0.012, chars: 30 };
    var BOX = 20;                         // 3D Primitive > Shape Type
    var s = { layers: {}, list: null, error: "", date: null, nextLook: 0, looked: false, reads: 0, note: "" };

    function log(msg) { if (msg !== s.note) { s.note = msg; Log("StruKture OSC: " + msg); } }
    function plural(n, one) { return n + " " + one + (n === 1 ? "" : "s"); }

    // ---- the list: a line per message and per change, oldest first
    function text(cell) {                 // "-" is empty (Notch drops an empty cell); %XX is a character a CSV or Notch could trip on
        cell = String(cell === undefined || cell === null ? "-" : cell);
        if (cell === "-") return "";
        try { return decodeURIComponent(cell); } catch (e) { return cell; }
    }
    function parse(rows) {
        var head = {}, out = { rev: 0, ids: [], log: {} }, i, r, id, e;
        if (!rows || !rows.length) return null;
        for (i = 0; i < rows[0].length; i++) head[String(rows[0][i]).replace(/^\ufeff/, "")] = i;
        if (head.rev === undefined || head.id === undefined || head.address === undefined) return null;
        // the last line counts the others: without it the file was read while it was being written
        for (i = rows.length - 1; i > 0 && !(rows[i] && rows[i].length > 1); i--) { }
        if (i < 1 || rows[i][0] !== "end" || Number(rows[i][1]) !== i - 1) return null;
        for (i = 1; i < rows.length; i++) {
            r = rows[i];
            if (!r || r.length <= head.address) continue;
            id = text(r[head.id]);
            e = { rev: Number(r[head.rev]), id: id, sent: r[head.state] !== "gone", name: text(r[head.name]), address: text(r[head.address]),
                  scale: Number(r[head.scale]), offset: Number(r[head.offset]), group: text(r[head.group]) };
            if (!(e.rev > 0) || !id || e.address.charAt(0) !== "/" || isNaN(e.scale) || isNaN(e.offset)) continue;
            if (!out.log.hasOwnProperty(id)) { out.log[id] = []; out.ids.push(id); }
            out.log[id].push(e);
            if (e.rev > out.rev) out.rev = e.rev;
        }
        return out;
    }
    // what a message was in the list of `rev`: null before it was there
    function at(list, id, rev) {
        var l = list.log[id], i, hit = null;
        for (i = 0; i < l.length; i++) if (l[i].rev <= rev) hit = l[i];
        return hit;
    }

    // ---- Notch
    function layerNow() {
        try { if (UpdateContext && UpdateContext.Layer) return UpdateContext.Layer; } catch (e) { }
        try { if (Document.GetNumLayers() === 1) return Document.GetLayer(0); } catch (e) { }
        return null;                      // paused, and more than one composition: the first frame says which is this one's
    }
    function each(layer, fn) { var n = layer.GetNumNodes(), i, node; for (i = 0; i < n; i++) { node = layer.GetNode(i); if (node) fn(node); } }
    function rootOf(layer) {
        var root = null;
        each(layer, function (n) { if (!root && n.GetCategoryAndType() === "Test::Root") root = n; });
        return root || layer.FindNode("Root") || null;
    }
    // the Javascript node this script runs in; while Notch is paused, the one named as this script names it
    function ownNode(layer) {
        var own = null;
        try { if (UpdateContext && UpdateContext.Node) own = UpdateContext.Node; } catch (e) { }
        if (!own) each(layer, function (n) { if (!own && n.GetName().indexOf(NODE_NAME) === 0) own = n; });
        return own;
    }
    function appliedRev(layer) {
        var own = ownNode(layer), m = own ? /^StruKture OSC list (\d{6,})/.exec(own.GetName()) : null;
        return m ? Number(m[1]) : 0;
    }
    function receivers(layer) {           // address -> its receivers (a copy of one listens to the same message)
        var by = {};
        each(layer, function (n) {
            var a;
            if (n.GetCategoryAndType() !== MODIFIER) return;
            a = n.GetString(A_ADDRESS);
            if (!a) return;
            if (!by.hasOwnProperty(a)) by[a] = [];
            by[a].push(n);
        });
        return by;
    }
    // meters: with the first receivers only (a Null you delete stays deleted), and then for as long as it is there
    function metersIn(layer, first) {
        var own;
        if (METERS !== true && METERS !== "auto") return false;
        if (layer.FindNode(METERS_NAME)) return true;
        if (!first) return false;
        own = METERS === true ? null : ownNode(layer);
        return METERS === true || (!!own && own.GetName() === NODE_NAME + NEW);
    }
    function near(a, b) { return Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(a), Math.abs(b)); }
    function ranged(e) { return !(near(e.scale, 1) && near(e.offset, 0)); }
    // a 0-1 message multiplies what the property is set to; one with a range of its own gives the property's value
    function operation(e) { return ranged(e) ? REPLACE : MULTIPLY; }

    // ---- what the list asks of this layer, against the list it has applied
    function plan(list, applied, have) {
        var p = { make: [], change: [], drop: [], keep: [], left: 0, kept: 0 }, now = {}, moving = {}, others = {}, i, k, id, e, was, l, old;
        for (i = 0; i < list.ids.length; i++) {
            e = at(list, list.ids[i], list.rev);
            if (e && e.sent) now[e.address] = true;
            e = applied ? at(list, list.ids[i], applied) : null;
            if (e) others[e.address] = true;                  // the receiver there is that message's
        }
        for (i = 0; i < list.ids.length; i++) {
            id = list.ids[i];
            e = at(list, id, list.rev);
            was = applied ? at(list, id, applied) : null;
            if (was && !was.sent && !have.hasOwnProperty(was.address)) was = null;      // it comes back, and its marked receiver was deleted
            if (!was) {                   // new since then - or the list it applied is not known: look for it at every address it had
                if (!e.sent) continue;
                old = null;
                if (!have.hasOwnProperty(e.address)) {
                    l = list.log[id];
                    for (k = l.length - 1; k >= 0 && !old; k--) if (have.hasOwnProperty(l[k].address) && !now[l[k].address] && !others[l[k].address]) old = l[k];
                }
                if (old) { p.change.push({ was: old, now: e }); moving[old.address] = true; }
                else p.make.push(e);
            } else if (!e.sent) {
                if (was.sent && !now[e.address]) p.drop.push(was);
            } else {
                p.change.push({ was: was, now: e });
                if (was.address !== e.address) moving[was.address] = true;
            }
        }
        // a receiver already listens to it (one of yours, or made before Notch was closed half way): left as it is
        for (i = p.make.length - 1; i >= 0; i--) if (have.hasOwnProperty(p.make[i].address) && !moving[p.make[i].address]) { p.kept++; p.keep.push(p.make[i]); p.make.splice(i, 1); }
        return p;
    }

    // ---- making
    function set(node, e, bad) {
        node.SetString(A_ADDRESS, e.address);
        node.SetFloat(A_SCALE, e.scale);
        node.SetFloat(A_OFFSET, e.offset);
        node.SetInt(A_OP, operation(e));
        if (node.GetString(A_ADDRESS) !== e.address) bad.push(e.name + " (the address did not take)");
    }
    function span(layer, node) { node.SetStartEndTime(layer.GetStartTime(), layer.GetEndTime()); }

    // where receivers go in the nodegraph: below everything that is there, a column for each song (more for a long one);
    // one made later goes under its song's others
    function places(layer, list, have, meters) {
        var g = { cols: {}, x: null, y: null, next: null, taken: [] }, root = rootOf(layer), rp = root ? root.GetNodeGraphPosition() : null, low = null, i, e, pos;
        each(layer, function (n) { var q = n.GetNodeGraphPosition(); if (q) { g.taken.push(q); if (low === null || q[1] > low) low = q[1]; } });
        g.x = rp ? rp[0] : 0;
        g.y = (low === null ? 0 : low) + LAYOUT.below;
        for (i = 0; i < list.ids.length; i++) {
            e = at(list, list.ids[i], list.rev);
            if (!e || !have.hasOwnProperty(e.address)) continue;
            pos = have[e.address][0].GetNodeGraphPosition();
            if (!pos) continue;
            if (!g.cols.hasOwnProperty(e.group) || pos[0] > g.cols[e.group].x + 1 || (pos[0] > g.cols[e.group].x - 1 && pos[1] > g.cols[e.group].y)) g.cols[e.group] = { x: pos[0], y: pos[1], n: 0 };
            if (g.next === null || pos[0] > g.next) g.next = pos[0];
        }
        g.width = meters ? LAYOUT.meterCol + LAYOUT.gap : LAYOUT.col + LAYOUT.gap;
        g.next = g.next === null ? g.x : g.next + g.width;
        return g;
    }
    function place(g, group) {
        var c = g.cols[group], k, hit;
        if (!c || !g.cols.hasOwnProperty(group) || c.n >= LAYOUT.rows) { c = g.cols[group] = { x: g.next, y: g.y - LAYOUT.row, n: 0 }; g.next += g.width; }
        c.n++;
        do {
            c.y += LAYOUT.row;
            hit = false;
            for (k = 0; k < g.taken.length; k++) if (Math.abs(g.taken[k][0] - c.x) < 200 && Math.abs(g.taken[k][1] - c.y) < LAYOUT.row / 2) { hit = true; break; }
        } while (hit);
        g.taken.push([c.x, c.y]);
        return [c.x, c.y];
    }

    // the meters: a label with a bar beside it, row by row under one Null that is scaled so all of them fit the camera
    function grid(count) {                // as many columns as show the rows largest
        var c, rows, f, best = null;
        for (c = 1; c <= 12; c++) {
            rows = Math.ceil(count / c);
            f = Math.min(1, VIEW.width / (c * VIEW.colW), VIEW.height / (rows * VIEW.rowH));
            if (!best || f > best.scale + 1e-6) best = { cols: c, rows: rows, scale: f };
        }
        return best;
    }
    function meterAt(i, g) {              // where a label ends and its bar begins
        return [(Math.floor(i / g.rows) - g.cols / 2) * VIEW.colW + VIEW.label, ((g.rows - 1) / 2 - (i % g.rows)) * VIEW.rowH];
    }
    function meterCount(layer) { var c = 0; each(layer, function (n) { if (n.GetCategoryAndType() === "3D::Text" && n.GetName().indexOf(METER) === 0) c++; }); return c; }
    function layMeters(layer) {           // every label at its row, in the order they were made
        var c = meterCount(layer), i = 0, home = layer.FindNode(METERS_NAME), g, f;
        if (!home || !c) return;
        g = grid(c); f = g.scale;
        each(layer, function (n) {
            var q;
            if (n.GetCategoryAndType() !== "3D::Text" || n.GetName().indexOf(METER) !== 0) return;
            q = meterAt(i++, g);
            n.SetFloat("Transform.Position X", q[0]);
            n.SetFloat("Transform.Position Y", q[1]);
        });
        home.SetFloat("Transform.Scale X", f); home.SetFloat("Transform.Scale Y", f); home.SetFloat("Transform.Scale Z", f);
    }
    // " :" keeps the bar off the letters: Notch draws no space at the end, not even a no-break one. A long name loses its middle
    function meterText(name) { return (name.length > VIEW.chars ? name.slice(0, 10) + "..." + name.slice(13 - VIEW.chars) : name) + " :"; }
    // the labels of the messages in `list` ({was, now}), found before any is renamed: two may trade names
    function relabel(layer, list) {
        var i, found = [], f;
        for (i = 0; i < list.length; i++) if (list[i].was !== list[i].now) {
            f = { label: layer.FindNode(METER + list[i].was), bar: layer.FindNode("BAR " + list[i].was), was: list[i].was, now: list[i].now };
            if (f.label) found.push(f);
        }
        for (i = 0; i < found.length; i++) {
            f = found[i];
            if (f.label.GetString("Attributes.Text String") === meterText(f.was)) f.label.SetString("Attributes.Text String", meterText(f.now));
            f.label.SetName(METER + f.now);
            if (f.bar) f.bar.SetName("BAR " + f.now);
        }
    }
    function makeMeter(layer, home, mod, e, pos) {
        var label = layer.CreateNode("3D::Text"), bar = layer.CreateNode("3D::3D Primitive");
        if (!label || !bar) return;
        label.SetName(METER + e.name);
        home.AddChild(label);
        label.SetString("Attributes.Text String", meterText(e.name));
        label.SetInt("Attributes.Justification", 1);
        label.SetInt("Material.Lit", 0);
        label.SetInt("Attributes.Extrude", 0);
        label.SetFloat("Attributes.Point Size", 64);
        label.SetFloat("Attributes.Size Scale", VIEW.text);
        span(layer, label);
        bar.SetName("BAR " + e.name);
        label.AddChild(bar);
        // the property is the bar at full: the receiver multiplies it, so the bar grows to the right from the label
        bar.SetInt("Attributes.Shape Type", BOX);
        bar.SetFloat("Attributes.Size X", VIEW.bar);
        bar.SetFloat("Attributes.Size Y", 0.5);
        bar.SetFloat("Attributes.Size Z", 0.1);
        bar.SetFloat("Transform.Position X", VIEW.bar / 2);
        bar.SetFloat("Transform.Position Y", 0.38);        // the middle of the letters: a Text stands on its baseline
        bar.SetInt("Material.Lit", 0);
        bar.SetString("Material.Colour", "1,0.302,0.561,1");
        span(layer, bar);
        bar.AddInput(mod, "Size X");
        bar.AddInput(mod, "Position X");
        label.SetNodeGraphPosition(pos[0] + 260, pos[1]);
        bar.SetNodeGraphPosition(pos[0] + 520, pos[1]);
    }
    function meterHome(layer) {
        var home = layer.FindNode(METERS_NAME), root, rp;
        if (home) return home;
        root = rootOf(layer);
        home = layer.CreateNode("3D::Null");
        if (!home || !root) return null;
        home.SetName(METERS_NAME);
        root.AddChild(home);
        span(layer, home);
        rp = root.GetNodeGraphPosition();
        if (rp) home.SetNodeGraphPosition(rp[0] + 340, rp[1] + LAYOUT.below * 2);
        return home;
    }
    function make(layer, e, job) {
        var node = layer.CreateNode(MODIFIER), pos;
        if (!node) throw new Error("Notch made no OSC Modifier");
        node.SetName(e.name);
        set(node, e, job.bad);
        span(layer, node);
        pos = place(job.g, e.group);
        node.SetNodeGraphPosition(pos[0], pos[1]);
        // a meter shows 0-1; a message with a range of its own has none
        if (job.meters && !ranged(e)) { makeMeter(layer, job.meters, node, e, pos); job.metered = true; }
        job.made++;
    }

    // ---- the receivers it has: changed in place, from one look at them, so two messages can trade addresses
    function rename(node, from, to) { var n = node.GetName(); if (n === to || (n !== from && n !== GONE + from)) return false; node.SetName(to); return true; }
    function unmark(node) { var n = node.GetName(); if (n.indexOf(GONE) === 0) node.SetName(n.slice(GONE.length)); }      // also on a name of yours
    function change(layer, job) {
        var i, j, c, nodes, node, touched, labels = [];
        for (i = 0; i < job.p.change.length; i++) { c = job.p.change[i]; labels.push({ was: (c.was.sent ? "" : GONE) + c.was.name, now: c.now.name }); }
        for (i = 0; i < job.p.drop.length; i++) labels.push({ was: job.p.drop[i].name, now: GONE + job.p.drop[i].name });
        relabel(layer, labels);
        for (i = 0; i < job.p.change.length; i++) {
            c = job.p.change[i];
            nodes = job.have.hasOwnProperty(c.was.address) ? job.have[c.was.address] : [];
            if (!nodes.length) { if (!job.have.hasOwnProperty(c.now.address)) job.left++; continue; }
            touched = false;
            for (j = 0; j < nodes.length; j++) {
                node = nodes[j];
                if (c.was.address !== c.now.address) { node.SetString(A_ADDRESS, c.now.address); touched = true; }
                if (!near(c.was.scale, c.now.scale) && near(node.GetFloat(A_SCALE), c.was.scale)) { node.SetFloat(A_SCALE, c.now.scale); touched = true; }
                if (!near(c.was.offset, c.now.offset) && near(node.GetFloat(A_OFFSET), c.was.offset)) { node.SetFloat(A_OFFSET, c.now.offset); touched = true; }
                if (ranged(c.was) !== ranged(c.now) && near(node.GetFloat(A_OP), operation(c.was))) node.SetInt(A_OP, operation(c.now));
                if (!c.was.sent) { touched = true; unmark(node); }
                if (rename(node, c.was.name, c.now.name)) touched = true;
            }
            if (touched) job.changed++;
        }
        for (i = 0; i < job.p.keep.length; i++) {
            nodes = job.have[job.p.keep[i].address];
            for (j = 0; j < nodes.length; j++) unmark(nodes[j]);
        }
        for (i = 0; i < job.p.drop.length; i++) {
            nodes = job.have.hasOwnProperty(job.p.drop[i].address) ? job.have[job.p.drop[i].address] : [];
            for (j = 0; j < nodes.length; j++) if (nodes[j].GetName().indexOf(GONE) !== 0) nodes[j].SetName(GONE + nodes[j].GetName());
            if (nodes.length) job.dropped++;
        }
    }

    function finish(layer, st, job) {
        var own, words = [];
        change(layer, job);
        if (job.metered) layMeters(layer);
        own = ownNode(layer);
        st.named = !!own;
        if (own) own.SetName(NODE_NAME + job.rev);
        st.job = null;
        st.rev = job.rev;
        if (job.made) words.push(plural(job.made, "receiver") + " made");
        if (job.changed) words.push(job.changed + " updated");
        if (job.dropped) words.push(job.dropped + " no longer sent (marked, not deleted)");
        if (job.p.kept) words.push(job.p.kept + " already there");
        if (job.left) words.push(job.left + " deleted or changed by hand, left as they are");
        log("list " + job.rev + " applied to \"" + layer.GetName() + "\": " + (words.length ? words.join(", ") : "nothing changed") +
            (job.made || job.changed || job.dropped ? " - save the project to keep it" : ""));
        if (job.bad.length) log("could not set " + job.bad.join(", "));
    }

    // one step: a frame's, or the Timer's while Notch is paused. True while there is more to make
    function step() {
        var layer = layerNow(), name, st, job, i, meters, own;
        look();
        if (!layer || !s.list) return false;
        name = layer.GetName();
        st = s.layers.hasOwnProperty(name) ? s.layers[name] : (s.layers[name] = { rev: null, job: null, failed: 0, named: true });
        if (!st.job) {
            if (st.rev === null) st.rev = appliedRev(layer);
            // paused, a node that is not named yet could not be told from others: a frame knows it
            if (!st.named && st.rev) { own = ownNode(layer); if (own) { own.SetName(NODE_NAME + st.rev); st.named = true; } }
            // applied already; an older one is the list the project was saved with, until its file has been read
            if (s.list.rev <= st.rev || st.failed >= 3) return false;
            job = { rev: s.list.rev, have: receivers(layer), at: 0, made: 0, changed: 0, dropped: 0, left: 0, bad: [], metered: false };
            job.p = plan(s.list, st.rev, job.have);
            meters = metersIn(layer, st.rev === 0);
            job.g = places(layer, s.list, job.have, meters);
            job.meters = meters && job.p.make.length ? meterHome(layer) : null;
            st.job = job;
        }
        job = st.job;
        try {
            for (i = 0; i < PER_STEP && job.at < job.p.make.length; i++) make(layer, job.p.make[job.at++], job);
            if (job.at >= job.p.make.length) finish(layer, st, job);
        } catch (e) {
            st.job = null;                // the next step plans again from what is there
            st.failed++;
            log("could not make the receivers: " + e + (st.failed >= 3 ? " - stopped trying" : ""));
        }
        return !!st.job;
    }

    // ---- reading the list: the project's copy at first, then the file whenever its date changes
    // the list Notch holds; false when there is none, or not all of it
    function read() {
        var res = Document.FindResourceByName(OSC_LIST), list;
        if (!res) { log("no resource named \"" + OSC_LIST + "\" - drag StruKture's list into Resources"); return false; }
        list = parse(res.GetCSVFileContents2D());
        if (!list) { log("\"" + OSC_LIST + "\" is not StruKture's OSC list, or not all of it"); return false; }
        if (!s.list || list.rev >= s.list.rev) s.list = list;                       // else a file older than what the project holds
        return true;
    }
    function reload() { var res = Document.FindResourceByName(OSC_LIST); if (res) { try { res.ReloadResource(); } catch (e) { } } }
    function look() {
        var now = Date.now() / 1000, date = null;
        if (s.looked && (now < s.nextLook || !(RELOAD_EVERY > 0) || (s.list && !OSC_LIST_FILE))) return;
        s.nextLook = now + (RELOAD_EVERY > 0 ? RELOAD_EVERY : 1e9);
        if (!s.looked || !s.list) { s.looked = true; read(); }
        if (!OSC_LIST_FILE || !(RELOAD_EVERY > 0)) return;
        // Notch reloads a file after the script's turn: straight after asking, it still holds the old one. So the next looks read it
        if (s.reads > 0) { s.reads--; if (!read() && !s.reads) s.date = null; }     // caught half written: ask again
        try { date = GetFileModifiedDate(OSC_LIST_FILE); } catch (e) { date = null; }
        if (!date) read();                // the file is not on this computer: a newer list may have been put into Resources
        else if (date !== s.date) { s.date = date; reload(); s.reads = READS; }
        if (s.reads > 0) s.nextLook = now + Math.min(0.5, RELOAD_EVERY);
    }

    return { step: step, parse: parse, plan: plan, state: s };
})();

function Init() {
    // Builder runs no frames while it is paused: a Timer works then (and one look a second is enough while it plays)
    try { CancelTimer("StruKtureOSC"); } catch (e) { }
    Timer(0.5, function () { var end = Date.now() + 100; while (STKOsc.step() && Date.now() < end) { } }, "StruKtureOSC", true);
}

function Update() { STKOsc.step(); }
