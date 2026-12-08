
// ---------------------------------------------------------------- StruKture Lyrics Scene: the scene
// As soon as it runs in a layer it builds what the lyrics need, as children of the layer's root: a renderer, a camera,
// a light and the three Text nodes, centred. A node it finds by name is left as it is - move them, change their font,
// size and colour in Builder, save the project, and from then on the script only writes their text. Everything it does,
// and anything that goes wrong, is in Notch's Log (View > Log Window).
// Measured in Builder 1.0.2.30 (0.47.3): the root is a Test::Root named after the template ("Untitled Composition"),
// so it is found by type, never by the name "Root"; a write to a property that does not exist fails silently (and
// inside a script SetFloat / SetString return undefined either way), so every write is read back; and nodes made by a
// script keep the composition's length of the moment they were made, so they are stretched again whenever it grows.
var EXAMPLE_SCENE = [
    { type: "Rendering::Standard Renderer", name: "Lyrics Renderer", group: "view" },
    { type: "Cameras::Orbit Camera", name: "Lyrics Camera", group: "view", floats: { "Attributes.Zoom Factor": 1 } },
    { type: "Lighting::Directional Light", name: "Lyrics Light", group: "view" },
    { type: "3D::Text", name: "LYRIC WORD", group: "text", colour: "1,0.302,0.561,1", ints: { "Attributes.Justification": 2, "Material.Lit": 0, "Attributes.Extrude": 0 },
      floats: { "Attributes.Point Size": 64, "Attributes.Size Scale": 0.02, "Transform.Position Y": 1.5 } },
    { type: "3D::Text", name: "LYRIC LINE", group: "text", colour: "1,1,1,1", ints: { "Attributes.Justification": 2, "Material.Lit": 0, "Attributes.Extrude": 0 },
      floats: { "Attributes.Point Size": 64, "Attributes.Size Scale": 0.012, "Transform.Position Y": 0 } },
    { type: "3D::Text", name: "LYRIC NEXT", group: "text", colour: "0.6,0.6,0.65,1", ints: { "Attributes.Justification": 2, "Material.Lit": 0, "Attributes.Extrude": 0 },
      floats: { "Attributes.Point Size": 64, "Attributes.Size Scale": 0.0075, "Transform.Position Y": -1.2 } },
    // [0.48.1] the line only while it is sung: from its first word to the end of its last, nothing before or after
    { type: "3D::Text", name: "LYRIC LIVE", group: "text", colour: "1,0.85,0.3,1", ints: { "Attributes.Justification": 2, "Material.Lit": 0, "Attributes.Extrude": 0 },
      floats: { "Attributes.Point Size": 64, "Attributes.Size Scale": 0.012, "Transform.Position Y": -2.6 } }
];

var __stkScene = { built: false, tries: 0, end: null };

// where the nodes it makes go in the nodegraph (a script's nodes land at 0,0, on top of each other): a column to the
// right of the root, below whatever is already there, the Text nodes a gap after the renderer, camera and light. The
// gaps leave room for a box round each group: select its three nodes and press Shift+K. A script can't draw one - a
// Region has no position it can set - and Notch pads a Region about 140 above its nodes (title, notes) and 60 below
var LAYOUT = { right: 340, step: 80, gap: 200, below: 210, band: 200 };

// the layer's root: by type (its name is the template's), then index 0, then the name the manual gives
function __stkRoot(layer) {
    var n = layer.GetNumNodes(), i, node;
    for (i = 0; i < n; i++) { node = layer.GetNode(i); if (node && node.GetCategoryAndType() === "Test::Root") return node; }
    node = layer.GetNode(0);
    if (node && node.GetCategoryAndType() === "Test::Root") return node;
    return layer.FindNode("Root") || null;
}

// one node: made, named, put under the root, given the whole composition and styled; what did not take goes to bad
function __stkMake(layer, root, spec, bad) {
    var node, k;
    node = layer.CreateNode(spec.type);
    if (!node) throw new Error("Notch made no " + spec.type);
    if (node.SetName(spec.name) === false) bad.push(spec.name + ": could not be named");
    if (root.AddChild(node) === false) bad.push(spec.name + ": could not be put under the root");
    if (node.SetStartEndTime(layer.GetStartTime(), layer.GetEndTime()) !== true) bad.push(spec.name + ": could not be given the composition's length");
    // SetFloat and SetString return undefined whether the property exists or not (only SetInt says true), so a write
    // is checked by reading it back: Get* returns undefined for a property the node does not have
    if (spec.floats) for (k in spec.floats) { node.SetFloat(k, spec.floats[k]); if (typeof node.GetFloat(k) !== "number") bad.push(spec.name + " has no property \"" + k + "\""); }
    if (spec.ints) for (k in spec.ints) if (node.SetInt(k, spec.ints[k]) !== true) bad.push(spec.name + " has no property \"" + k + "\"");
    if (spec.colour) { node.SetString("Material.Colour", spec.colour); if (node.GetString("Material.Colour") === undefined) bad.push(spec.name + " has no property \"Material.Colour\""); }
}

function __stkBuildScene(layer) {
    var root, i, spec, made = [], failed = [], bad = [];
    root = __stkRoot(layer);
    if (!root) throw new Error("this layer has no root node (no Test::Root)");
    for (i = 0; i < EXAMPLE_SCENE.length; i++) {
        spec = EXAMPLE_SCENE[i];
        if (layer.FindNode(spec.name)) continue;
        try { __stkMake(layer, root, spec, bad); made.push(spec.name); }
        catch (e) { failed.push(spec.name + " (" + e + ")"); }
    }
    try { __stkPlace(layer, root, made); } catch (e) { Log("StruKture Lyrics Scene: could not lay the nodes out in the nodegraph: " + e); }
    if (made.length) Log("StruKture Lyrics Scene: made " + made.join(", ") + " under \"" + root.GetName() + "\" - save the project to keep them" +
                         (made.indexOf("Lyrics Camera") >= 0 ? ". To see them framed, set the root's Current Camera to Lyrics Camera (Orbit View is the editor's camera)" : ""));
    else if (!failed.length) Log("StruKture Lyrics Scene: the scene is already here - writing the lyrics into it");
    if (failed.length) Log("StruKture Lyrics Scene: could not make " + failed.join(", "));
    if (bad.length) Log("StruKture Lyrics Scene: " + bad.join("; "));
    __stkStretch(layer);                       // a scene saved before the composition got longer spans it again too
}

function __stkPlace(layer, root, made) {
    var at, x, y, low = null, i, n, p, spec, group = null, below = {}, taken = [];
    if (!made.length || typeof root.GetNodeGraphPosition !== "function") return;
    at = root.GetNodeGraphPosition();
    if (!at) return;
    x = at[0] + LAYOUT.right;
    for (i = 0; i < layer.GetNumNodes(); i++) {
        n = layer.GetNode(i);
        if (!n || made.indexOf(n.GetName()) >= 0) continue;
        p = n.GetNodeGraphPosition();                          // undefined for a Region or a Comment
        if (!p) continue;
        taken.push(p);
        if (Math.abs(p[0] - x) < LAYOUT.band && (low === null || p[1] > low)) low = p[1];
    }
    // the first free place at or below (px, py): never on top of a node that is there
    function spot(px, py) {
        var k, hit = true;
        while (hit) {
            hit = false;
            for (k = 0; k < taken.length; k++) if (Math.abs(taken[k][0] - px) < LAYOUT.band && Math.abs(taken[k][1] - py) < LAYOUT.step / 2) { hit = true; py += LAYOUT.step; break; }
        }
        taken.push([px, py]);
        return py;
    }
    // a node made into a scene that is already here (LYRIC LIVE, new in 0.48.1, in a saved project) joins its group,
    // under the group's lowest node - in Lyric Visualizer.dfx that is inside the LYRIC TEXT box
    for (i = 0; i < EXAMPLE_SCENE.length; i++) {
        spec = EXAMPLE_SCENE[i];
        n = made.indexOf(spec.name) < 0 ? layer.FindNode(spec.name) : null;
        p = n ? n.GetNodeGraphPosition() : null;
        if (p && (!below[spec.group] || p[1] > below[spec.group][1])) below[spec.group] = p;
    }
    y = low === null ? at[1] : low + LAYOUT.below;
    for (i = 0; i < EXAMPLE_SCENE.length; i++) {
        spec = EXAMPLE_SCENE[i];
        if (made.indexOf(spec.name) < 0) continue;
        n = layer.FindNode(spec.name);
        if (below[spec.group]) {
            below[spec.group] = [below[spec.group][0], spot(below[spec.group][0], below[spec.group][1] + LAYOUT.step)];
            n.SetNodeGraphPosition(below[spec.group][0], below[spec.group][1]);
            continue;
        }
        if (group !== null && spec.group !== group) y += LAYOUT.gap;
        group = spec.group;
        y = spot(x, y);
        n.SetNodeGraphPosition(x, y);
        y += LAYOUT.step;
    }
}

// the scene's nodes over the whole composition: Notch does not stretch nodes a script made when it gets longer
function __stkStretch(layer) {
    var start = layer.GetStartTime(), end = layer.GetEndTime(), i, node, done = [];
    __stkScene.end = end;
    for (i = 0; i < EXAMPLE_SCENE.length; i++) {
        node = layer.FindNode(EXAMPLE_SCENE[i].name);
        if (node && node.SetStartEndTime(start, end) === true) done.push(EXAMPLE_SCENE[i].name);
    }
    return done;
}
function __stkFollowLength(layer) {
    var done;
    if (__stkScene.end === null || layer.GetEndTime() === __stkScene.end) return;
    done = __stkStretch(layer);
    if (done.length) Log("StruKture Lyrics Scene: the composition is now " + Math.round((layer.GetEndTime() - layer.GetStartTime()) / 6000) +
                         " s long - " + done.join(", ") + " follow it");
}

// the layer to build in: the frame's, or while Notch is paused (no frames) the project's only layer
function __stkLayer() {
    try { if (UpdateContext && UpdateContext.Layer) return UpdateContext.Layer; } catch (e) { }
    try { if (Document.GetNumLayers() === 1) return Document.GetLayer(0); } catch (e) { }
    return null;
}

function __stkTryBuild() {
    var layer;
    if (__stkScene.built) return;
    layer = __stkLayer();
    if (!layer) return;
    __stkScene.tries++;
    try {
        __stkBuildScene(layer);
        __stkScene.built = true;
    } catch (e) {
        Log("StruKture Lyrics Scene: could not build the scene: " + e);
        if (__stkScene.tries >= 5) { __stkScene.built = true; Log("StruKture Lyrics Scene: stopped trying - the Log above says why"); }
    }
}

function Init() {
    Log("StruKture Lyrics Scene: running - the lyrics come from \"" + LYRICS_CSV + "\" in Resources");
    __stkTryBuild();
    // not built yet, and Builder runs no frames while paused: a Timer builds the scene then too
    try { CancelTimer("StruKtureLyricsScene"); } catch (e) { }
    if (!__stkScene.built) {
        Timer(0.5, function () {
            __stkTryBuild();
            if (__stkScene.built) { try { CancelTimer("StruKtureLyricsScene"); } catch (e) { } }
        }, "StruKtureLyricsScene", true);
    }
    STKLyrics.load(true);
}
function Update() {
    __stkTryBuild();
    if (UpdateContext.Layer) __stkFollowLength(UpdateContext.Layer);
    STKLyrics.update();
}
