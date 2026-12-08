# filepath: StruKture/scripts/note_scheduler.py
# Pure helpers for Vizibeat-style note playback in TouchDesigner (no module-level op()).
# Import from a Script DAT or Textport: runScript on a parent that has access to `me`, `op`, etc.


def seconds_to_beats(time_sec, bpm):
    """Convert wall time to musical beats."""
    return (float(time_sec) * float(bpm)) / 60.0


def beats_to_seconds(beats, bpm):
    return (float(beats) * 60.0) / float(bpm)


def current_beat_from_transport(time_sec, bpm, loop_beats=None):
    """
    Current beat position. If loop_beats is a positive number, wrap beat into [0, loop_beats).
    """
    b = seconds_to_beats(time_sec, bpm)
    if loop_beats is not None and float(loop_beats) > 0:
        b = b % float(loop_beats)
    return b


def active_notes(notes, beat_float, epsilon=1e-9):
    """
    Return notes whose interval contains beat_float: start <= beat < start + duration.

    notes: iterable of dicts with keys startBeat, durationBeats, lane, velocity,
           optional id, tag, label, color
    """
    out = []
    b = float(beat_float)
    for n in notes:
        s = float(n['startBeat'])
        d = float(n['durationBeats'])
        if d <= epsilon:
            continue
        if b < s - epsilon or b >= s + d - epsilon:
            continue
        phase = (b - s) / d
        phase = max(0.0, min(1.0, phase))
        row = {
            'id': n.get('id', ''),
            'lane': int(n['lane']),
            'velocity': float(n['velocity']),
            'phase01': phase,
            'tag': n.get('tag', 'default'),
        }
        out.append(row)
    return out


def active_notes_table_rows(notes, beat_float, epsilon=1e-6):
    """Rows for Table DAT: id, lane, velocity, phase01, tag."""
    rows = []
    for r in active_notes(notes, beat_float, epsilon=epsilon):
        rows.append([r['id'], r['lane'], r['velocity'], r['phase01'], r['tag']])
    return rows


def aggregate_velocity_by_tag(active_rows):
    """
    active_rows: list of dicts from active_notes().
    Returns dict tag -> max velocity at this beat.
    """
    agg = {}
    for r in active_rows:
        t = r['tag']
        v = r['velocity']
        agg[t] = max(agg.get(t, 0.0), v)
    return agg


def notes_from_chop_slots(chop_or_dict, prefix='nle_n', max_slots=8):
    """
    Build note dicts from the web-UI CHOP channels (or a dict of name -> value).
    Empty slot: {prefix}{i}_start < 0

    chop_or_dict: td.CHOP with channel names, or dict from last sample.
    """
    def getv(name, default=0.0):
        if hasattr(chop_or_dict, 'chan'):
            c = chop_or_dict.chan(name)
            if c is None:
                return default
            try:
                return float(c.eval(0))
            except TypeError:
                return float(c.eval())
        return float(chop_or_dict.get(name, default))

    out = []
    for i in range(max_slots):
        s = getv('%s%d_start' % (prefix, i), -1.0)
        if s < 0:
            continue
        out.append({
            'id': 'chop_%d' % i,
            'startBeat': s,
            'durationBeats': max(1e-6, getv('%s%d_dur' % (prefix, i), 1.0)),
            'lane': int(round(getv('%s%d_lane' % (prefix, i), 0.0))),
            'velocity': max(0.0, min(1.0, getv('%s%d_vel' % (prefix, i), 1.0))),
            'tag': 'default',
        })
    return out


def _note_row_as_dict(r):
    """Accept dict (from active_notes) or table row list [id, lane, vel, phase01, tag]."""
    if isinstance(r, dict):
        return dict(r)
    if isinstance(r, (list, tuple)) and len(r) >= 5:
        return {
            'id': r[0],
            'lane': int(r[1]),
            'velocity': float(r[2]),
            'phase01': float(r[3]),
            'tag': r[4],
        }
    raise TypeError('with_curved_phase row must be dict or list of len>=5, got %r' % (type(r),))


def with_curved_phase(active_rows, curve_dict=None):
    """
    Return a shallow copy of each row with `phase_shaped01` = curve_eval(project.curve).
    If curve_dict is None or missing, copies rows and sets phase_shaped01 = phase01 (identity).

    curve_dict matches model `curve`: mode preset|bezier, presetIndex, c0x, c0y, c1x, c1y.

    active_rows: list from active_notes() or active_notes_table_rows() (dict or 5-column list).
    """
    if not curve_dict:
        out = []
        for r in active_rows:
            nr = _note_row_as_dict(r)
            nr['phase_shaped01'] = float(nr['phase01'])
            out.append(nr)
        return out
    import curve_eval as ce
    mode = 0.0 if curve_dict.get('mode') == 'preset' else 1.0
    pi = float(curve_dict.get('presetIndex', 0))
    c0x = float(curve_dict.get('c0x', 0.25))
    c0y = float(curve_dict.get('c0y', 0.1))
    c1x = float(curve_dict.get('c1x', 0.75))
    c1y = float(curve_dict.get('c1y', 0.9))
    out = []
    for r in active_rows:
        nr = _note_row_as_dict(r)
        ph = float(nr['phase01'])
        nr['phase_shaped01'] = ce.eval_curve(ph, mode, pi, c0x, c0y, c1x, c1y)
        out.append(nr)
    return out
