"""Read and patch a Notch project (.dfx) without Notch: the file is a zip whose `Demolition.script` member is the
project XML. Every edit is a text splice into that XML, decoded as latin-1 so every byte this module does not touch
is written back unchanged (Notch projects can hold bytes that are not UTF-8).

Layout (Notch 1.0.2.x, timeBase 6000 ticks per second):
  Scene > Layer(name, guid) > <Time><Segment start end .../></Time> + flat sibling <Effect name guid classId visible>
  Effect > <Time><Segment/></Time> > PropertyManager > GRP(name) > PRP(name, propertyType, numChannels, value)
  PRP may hold <Keyframe pre post><Key time value interp tangents tcb bez2d stan/>...</Keyframe> and
  <ExposedParameterSettings name uniqueId minVal maxVal .../>; a modifier drives a property through the target
  Effect's <InputLinks><InputLink guid=<modifier> inputName=<property>/>.
Stored effect names can carry a private marker suffix ("Point Renderer [__NWF_..__renderer]"); display() strips it.
"""
from __future__ import annotations

import re
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

XML_MEMBER = "Demolition.script"
TICKS = 6000
_ATTR = re.compile(r'([A-Za-z_][\w.-]*)="([^"]*)"')
_MARKER = re.compile(r"\s*\[__[^\]]*\]\s*$")
_EFFECT = re.compile(r"<Effect [^>]*>")
_KEYFRAME = re.compile(r"\s*<Keyframe [^>]*>.*?</Keyframe>", re.S)


def attrs(tag: str) -> dict:
    return dict(_ATTR.findall(tag))


def display(name: str) -> str:
    return _MARKER.sub("", name or "")


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


@dataclass
class Prop:
    group: str
    name: str
    ptype: str
    channels: int
    value: str
    start: int          # index of "<PRP"
    tag_end: int        # index just after the start tag's ">"
    end: int            # index of "</PRP>"
    keyed: int = 0      # number of <Key> elements
    exposed: dict | None = None

    @property
    def numeric(self) -> bool:
        return self.ptype == "1"

    def floats(self) -> list[float]:
        try:
            return [float(x) for x in self.value.split(",")]
        except ValueError:
            return []

    @property
    def looks_int(self) -> bool:
        return self.numeric and self.channels == 1 and "." not in self.value


@dataclass
class Effect:
    name: str
    guid: str
    class_id: str
    visible: str
    start: int
    tag_end: int
    end: int            # index of "</Effect>"
    props: list[Prop] = field(default_factory=list)
    inputs: list[tuple[str, str]] = field(default_factory=list)   # (source guid, inputName)

    @property
    def label(self) -> str:
        return display(self.name)

    def prop(self, name: str, group: str | None = None) -> Prop | None:
        hits = [p for p in self.props if norm(p.name) == norm(name) and (group is None or norm(p.group) == norm(group))]
        return hits[0] if len(hits) == 1 else None


@dataclass
class Layer:
    name: str
    guid: str
    start: int
    end: int
    seg_start: int
    seg_end: int
    effects: list[Effect] = field(default_factory=list)

    def effect(self, name: str) -> Effect | None:
        exact = [e for e in self.effects if e.label == name or e.name == name]
        if len(exact) == 1:
            return exact[0]
        loose = [e for e in self.effects if norm(e.label) == norm(name)]
        return loose[0] if len(loose) == 1 else None

    def root(self) -> Effect | None:
        """The composition's Root node: the effect that owns Background Colour and Composition Alpha."""
        for e in self.effects:
            names = {p.name for p in e.props}
            if "Background Colour" in names and "Composition Alpha" in names:
                return e
        return None


class DfxError(RuntimeError):
    pass


class Dfx:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        try:
            z = zipfile.ZipFile(self.path)
        except (zipfile.BadZipFile, OSError) as exc:
            raise DfxError(f"{self.path.name} is not a readable Notch project ({exc})") from exc
        with z:
            self.infos = z.infolist()
            members = [i for i in self.infos if i.filename == XML_MEMBER]
            if not members:
                raise DfxError(f"{self.path.name} has no {XML_MEMBER}")
            if members[0].flag_bits & 0x1:
                raise DfxError(f"{self.path.name} is an encrypted (store) project: its XML cannot be edited")
            self.blobs = {i.filename: z.read(i.filename) for i in self.infos}
        self.xml = self.blobs[XML_MEMBER].decode("latin-1")
        head = re.search(r"<Demolition [^>]*>", self.xml)
        self.root_attrs = attrs(head.group(0)) if head else {}
        if self.root_attrs.get("timeBase", str(TICKS)) != str(TICKS):
            raise DfxError(f"unexpected timeBase {self.root_attrs.get('timeBase')} (this kit knows 6000)")
        self.parse()

    # ------------------------------------------------------------------ parse
    def parse(self) -> None:
        x = self.xml
        self.layers: list[Layer] = []
        for m in re.finditer(r"<Layer [^>]*>", x):
            a = attrs(m.group(0))
            end = x.index("</Layer>", m.end())
            seg = re.compile(r"<Time>\s*<Segment [^>]*/>").search(x, m.end(), end)
            if not seg or seg.start() - m.end() > 20:
                raise DfxError(f"composition {a.get('name')!r} has no time segment where expected")
            layer = Layer(a.get("name", ""), a.get("guid", ""), m.start(), end, seg.start(), seg.end())
            for em in _EFFECT.finditer(x, m.end(), end):
                layer.effects.append(self._effect(em))
            self.layers.append(layer)

    def _effect(self, em: re.Match) -> Effect:
        x = self.xml
        a = attrs(em.group(0))
        end = x.index("</Effect>", em.end())
        e = Effect(a.get("name", ""), a.get("guid", ""), a.get("classId", ""), a.get("visible", "1"),
                   em.start(), em.end(), end)
        body_end = end
        group = ""
        pos = em.end()
        grp_rx = re.compile(r'<GRP name="([^"]*)"|<PRP [^>]*>')
        while True:
            m = grp_rx.search(x, pos, body_end)
            if not m:
                break
            if m.group(1) is not None:
                group = m.group(1)
                pos = m.end()
                continue
            pa = attrs(m.group(0))
            pend = x.index("</PRP>", m.end())
            inner = x[m.end():pend]
            ex = re.search(r"<ExposedParameterSettings [^>]*>", inner)
            e.props.append(Prop(group, pa.get("name", ""), pa.get("propertyType", ""), int(pa.get("numChannels", "0") or 0),
                                pa.get("value", ""), m.start(), m.end(), pend, inner.count("<Key "),
                                attrs(ex.group(0)) if ex else None))
            pos = pend
        links = re.search(r"<InputLinks>(.*?)</InputLinks>", x[em.end():end], re.S)
        if links:
            e.inputs = [(attrs(t).get("guid", ""), attrs(t).get("inputName", "")) for t in re.findall(r"<InputLink [^>]*>", links.group(1))]
        return e

    def layer(self, name: str | None) -> Layer:
        if name is None:
            if len(self.layers) == 1:
                return self.layers[0]
            raise DfxError("the project has several compositions; name one with --layer: "
                           + ", ".join(l.name for l in self.layers))
        hits = [l for l in self.layers if l.name == name] or [l for l in self.layers if norm(l.name) == norm(name)]
        if len(hits) != 1:
            raise DfxError(f"no single composition named {name!r} (have: {', '.join(l.name for l in self.layers)})")
        return hits[0]

    def effect_by_guid(self, guid: str) -> Effect | None:
        for l in self.layers:
            for e in l.effects:
                if e.guid == guid:
                    return e
        return None

    # ------------------------------------------------------------------ edits (each re-parses: positions move)
    def _splice(self, a: int, b: int, text: str) -> None:
        self.xml = self.xml[:a] + text + self.xml[b:]
        self.parse()

    def _find(self, layer: str, effect_guid: str, group: str, prop: str) -> tuple[Effect, Prop]:
        l = self.layer(layer)
        e = next((e for e in l.effects if e.guid == effect_guid), None)
        if e is None:
            raise DfxError(f"node {effect_guid} is not in {layer!r}")
        p = e.prop(prop, group)
        if p is None:
            raise DfxError(f"{e.label} has no single property {group}.{prop}")
        return e, p

    def set_keyframes(self, layer: str, effect_guid: str, group: str, prop: str, block: str) -> int:
        """Replace the property's keyframes with `block` (a <Keyframe> element); returns how many keys it had."""
        _, p = self._find(layer, effect_guid, group, prop)
        inner = self.xml[p.tag_end:p.end]
        old = inner.count("<Key ")
        rest = _KEYFRAME.sub("", inner).strip()
        self._splice(p.tag_end, p.end, "\n\t\t\t\t\t" + block + (("\t\t\t\t\t" + rest + "\n") if rest else "") + "\t\t\t")
        return old

    def clear_keyframes(self, layer: str, effect_guid: str, group: str, prop: str) -> int:
        _, p = self._find(layer, effect_guid, group, prop)
        inner = self.xml[p.tag_end:p.end]
        old = inner.count("<Key ")
        if old:
            self._splice(p.tag_end, p.end, _KEYFRAME.sub("", inner))
        return old

    def set_value(self, layer: str, effect_guid: str, group: str, prop: str, value: str) -> str:
        _, p = self._find(layer, effect_guid, group, prop)
        tag = self.xml[p.start:p.tag_end]
        new = re.sub(r'value="[^"]*"', 'value="%s"' % value, tag, count=1)
        self._splice(p.start, p.tag_end, new)
        return p.value

    def set_effect_attr(self, effect_guid: str, attr: str, value: str) -> str | None:
        e = self.effect_by_guid(effect_guid)
        if e is None:
            raise DfxError(f"no node {effect_guid}")
        tag = self.xml[e.start:e.tag_end]
        old = attrs(tag).get(attr)
        self._splice(e.start, e.tag_end, re.sub(r'(\s%s=")[^"]*(")' % re.escape(attr), r"\g<1>%s\g<2>" % value, tag, count=1))
        return old

    def remove_input_link(self, effect_guid: str, source_guid: str, input_name: str) -> bool:
        e = self.effect_by_guid(effect_guid)
        seg = self.xml[e.tag_end:e.end]
        rx = re.compile(r'\s*<InputLink guid="%s" inputName="%s"\s*/>' % (re.escape(source_guid), re.escape(input_name)))
        new, n = rx.subn("", seg, count=1)
        if n:
            self._splice(e.tag_end, e.end, new)
        return bool(n)

    def extend(self, layer: str, end_ticks: int) -> dict:
        """Make the composition, and every node that ran to its old end, last until end_ticks."""
        l = self.layer(layer)
        seg = attrs(self.xml[l.seg_start:l.seg_end].split("<Segment", 1)[1])
        old_end = int(seg.get("end", "0"))
        report = {"oldEnd": old_end, "newEnd": end_ticks, "nodes": 0}
        if end_ticks <= old_end:
            report["unchanged"] = True
            return report
        # the layer's own segment, then each effect whose first segment ended at the layer's old end
        spans = [(l.seg_start, l.seg_end)]
        for e in l.effects:
            m = re.compile(r"<Time>\s*<Segment [^>]*/>").search(self.xml, e.tag_end, e.end)
            if m and m.start() - e.tag_end < 20 and int(attrs(m.group(0).split("<Segment", 1)[1]).get("end", "-1")) == old_end:
                spans.append((m.start(), m.end()))
                report["nodes"] += 1
        for a, b in sorted(spans, reverse=True):
            block = self.xml[a:b]
            block = re.sub(r'(<Segment [^>]*\bend=")%d(")' % old_end, r"\g<1>%d\g<2>" % end_ticks, block, count=1)
            self.xml = self.xml[:a] + block + self.xml[b:]
        # the Time group mirrors of the segment ("Node Time" = start,end; "Duration (Timecode)" = ticks), in this
        # composition only: another one may be as long as this one was
        self.parse()
        l = self.layer(layer)
        block = self.xml[l.start:l.end]
        block = re.sub(r'(<PRP name="Node Time" [^>]*value="0,)%d(")' % old_end, r"\g<1>%d\g<2>" % end_ticks, block)
        block = re.sub(r'(<PRP name="Duration \(Timecode\)" [^>]*value=")%d(")' % old_end, r"\g<1>%d\g<2>" % end_ticks, block)
        self._splice(l.start, l.end, block)
        return report

    # ------------------------------------------------------------------ write
    def save(self, out: str | Path) -> Path:
        out = Path(out)
        if out.resolve() == self.path.resolve():
            raise DfxError("refusing to overwrite the source project; write a new file")
        data = self.xml.encode("latin-1")
        tmp = out.with_suffix(out.suffix + ".tmp")
        with zipfile.ZipFile(tmp, "w") as zo:
            for info in self.infos:
                blob = data if info.filename == XML_MEMBER else self.blobs[info.filename]
                zo.writestr(info, blob, compress_type=info.compress_type)
        tmp.replace(out)
        return out


def key_xml(tick: int, value: float, interp: int, h_in: tuple[float, float], h_out: tuple[float, float]) -> str:
    return ('<Key time="%d" value="%.6f" interp="%d" tangents="0.000000,0.000000" tcb="0.000000,0.000000,0.000000" '
            'bez2d="%.6f,%.6f,%.6f,%.6f" stan="false"/>' % (tick, value, interp, h_in[0], h_in[1], h_out[0], h_out[1]))


def keyframe_block(keys: list[str], pre: int = 1, post: int = 1) -> str:
    return ('<Keyframe pre="%d" post="%d">\n' % (pre, post)
            + "".join("\t\t\t\t\t\t" + k + "\n" for k in keys) + "\t\t\t\t\t</Keyframe>\n")
