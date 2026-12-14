"""Strukture Timeline's GPU monitor: the strip along the bottom of the show display (no TouchDesigner imports).

Once a frame tick() counts the frames TouchDesigner dropped and says when a poll is due, twice a second. poll() reads
- the NVIDIA card through its management library nvml.dll, loaded in this process with ctypes (nothing is launched):
  its name, LOAD %, the whole card's memory used / total (every program on the card, not only TouchDesigner), TEMP
  and POWER;
- without that library (another vendor's card, or none): the GPU figures TouchDesigner's Perform CHOP gives (asked only
  then: those driver queries are slow), LOAD and POWER "n/a";
- TouchDesigner's own figures (the Perform CHOP): FRAME ms against the frame's budget at the cook rate, FPS and RAM;
- DROPS since the last reset (a click on the cell), highlighted for DROP_HOT_S after a drop;
and keeps one row per cell: text, a fill fraction for its bar and whether it is "hot" (a warning colour): LOAD at
LOAD_HOT % or more, VRAM at VRAM_HOT of the card or more, TEMP at TEMP_HOT degrees or more, FRAME over its budget, FPS
under FPS_LOW of the cook rate. `rev` moves only when a cell changed, so the display rewrites only then.
"""
import ctypes
import os

KEYS = ('gpu', 'load', 'vram', 'temp', 'power', 'frame', 'fps', 'ram', 'drops')
LOAD_HOT = 90  # % GPU load
VRAM_HOT = 0.9  # of the card's memory
TEMP_HOT = 85.0  # degrees C
FPS_LOW = 0.9  # of the cook rate
DROP_HOT_S = 2.0  # seconds DROPS stays highlighted after a drop
POLLS_PER_S = 2
GB = 1073741824.0
NVML_OK = 0
NVML_TEMPERATURE_GPU = 0


class _Util(ctypes.Structure):
    _fields_ = [('gpu', ctypes.c_uint), ('memory', ctypes.c_uint)]


class _Mem(ctypes.Structure):
    _fields_ = [('total', ctypes.c_ulonglong), ('free', ctypes.c_ulonglong), ('used', ctypes.c_ulonglong)]


def nvml_paths():
    """Where nvml.dll is: System32 (the driver installs it there), else the older NVSMI folder."""
    root = os.environ.get('SystemRoot', r'C:\Windows')
    pf = os.environ.get('ProgramFiles', r'C:\Program Files')
    return [os.path.join(root, 'System32', 'nvml.dll'), os.path.join(pf, 'NVIDIA Corporation', 'NVSMI', 'nvml.dll')]


def short_name(name):
    return name.replace('NVIDIA ', '').replace('GeForce ', '').strip()


class Nvml:
    """One NVIDIA card (GPU Index; nvml counts cards from 0) through nvml.dll. open() once; read() each poll. `why`
    says why it is not open (no library, it refused, no card at that index)."""

    def __init__(self, index=0, paths=None, loader=None, isfile=None):
        self.index = max(0, int(index))
        self._paths = paths
        self._loader = loader or ctypes.CDLL
        self._isfile = isfile or os.path.isfile
        self.lib, self.dev, self.name, self.why = None, None, '', ''
        self.tried = False

    def open(self):
        """True when the card answers. Tried once; a later call returns what the first found."""
        if self.tried:
            return self.lib is not None
        self.tried = True
        path = next((p for p in (self._paths if self._paths is not None else nvml_paths()) if self._isfile(p)), None)
        if path is None:
            self.why = 'no NVIDIA library (nvml.dll)'
            return False
        try:
            lib = self._loader(path)
            lib.nvmlDeviceGetHandleByIndex_v2.argtypes = [ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p)]
            lib.nvmlDeviceGetUtilizationRates.argtypes = [ctypes.c_void_p, ctypes.POINTER(_Util)]
            lib.nvmlDeviceGetMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.POINTER(_Mem)]
            lib.nvmlDeviceGetPowerUsage.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint)]
            lib.nvmlDeviceGetName.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint]
            lib.nvmlDeviceGetTemperature.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_uint)]
            if lib.nvmlInit_v2() != NVML_OK:
                self.why = 'the NVIDIA library did not start'
                return False
            dev = ctypes.c_void_p()
            if lib.nvmlDeviceGetHandleByIndex_v2(self.index, ctypes.byref(dev)) != NVML_OK:
                self.why = 'no NVIDIA card at GPU index %d' % self.index
                return False
            buf = ctypes.create_string_buffer(96)
            if lib.nvmlDeviceGetName(dev, buf, 96) == NVML_OK:
                self.name = short_name(buf.value.decode(errors='replace'))
        except (OSError, AttributeError) as e:
            self.why = 'the NVIDIA library could not be used (%s)' % e
            return False
        self.lib, self.dev, self.why = lib, dev, ''
        return True

    def read(self):
        """{load %, used GB, total GB, temp C, power W}; a figure the card did not give is None."""
        out = {'load': None, 'used': None, 'total': None, 'temp': None, 'power': None}
        lib, dev = self.lib, self.dev
        if lib is None:
            return out
        util, mem, watts, deg = _Util(), _Mem(), ctypes.c_uint(), ctypes.c_uint()
        if lib.nvmlDeviceGetUtilizationRates(dev, ctypes.byref(util)) == NVML_OK:
            out['load'] = int(util.gpu)
        if lib.nvmlDeviceGetMemoryInfo(dev, ctypes.byref(mem)) == NVML_OK:
            out['used'], out['total'] = mem.used / GB, mem.total / GB
        if lib.nvmlDeviceGetPowerUsage(dev, ctypes.byref(watts)) == NVML_OK:
            out['power'] = watts.value / 1000.0
        if lib.nvmlDeviceGetTemperature(dev, NVML_TEMPERATURE_GPU, ctypes.byref(deg)) == NVML_OK:
            out['temp'] = float(deg.value)
        return out


def _clamp(v):
    return min(max(float(v), 0.0), 1.0)


def rows(name, card, perf, rate, drops, drop_hot):
    """{key: (text, fill fraction, hot)} for the strip's cells. card: {load, used, total, temp, power} (None: not
    given); perf: {msec, fps, ram_mb} from the Perform CHOP; rate: the cook rate."""
    load, used, total, temp, power = (card.get(k) for k in ('load', 'used', 'total', 'temp', 'power'))
    rate = float(rate) if rate else 60.0
    budget = 1000.0 / rate
    msec, fps, ram = perf.get('msec'), perf.get('fps'), perf.get('ram_mb')
    full = used / total if used is not None and total else None
    out = {
        'gpu': (name or 'n/a', 0.0, False),
        'load': ('%d %%' % load if load is not None else 'n/a', _clamp((load or 0) / 100.0),
                 load is not None and load >= LOAD_HOT),
        'vram': ('%.1f / %.1f GB' % (used, total) if full is not None else 'n/a', _clamp(full or 0.0),
                 full is not None and full >= VRAM_HOT),
        'temp': ('%d\u00b0C' % round(temp) if temp else 'n/a', _clamp((temp - 30.0) / 60.0) if temp else 0.0,
                 bool(temp) and temp >= TEMP_HOT),
        'power': ('%d W' % round(power) if power is not None else 'n/a', 0.0, False),
        'frame': ('%.1f ms' % msec if msec is not None else 'n/a', _clamp(msec / budget) if msec is not None else 0.0,
                  msec is not None and msec > budget),
        'fps': ('%d' % round(fps) if fps is not None else 'n/a', 0.0, fps is not None and fps < rate * FPS_LOW),
        'ram': ('%.1f GB' % (ram / 1024.0) if ram is not None else 'n/a', 0.0, False),
        'drops': ('%d' % drops, 0.0, bool(drop_hot)),
    }
    return out


def mem_text(mb):
    """A scene COMP's memory for the set list: '412 MB', '1.4 GB', '0 MB'; '' when not measured."""
    if mb is None:
        return ''
    if mb >= 1000.0:
        return '%.1f GB' % (mb / 1024.0)
    return '%d MB' % round(mb)


class Monitor:
    """The strip's figures. tick(frame, dropped, rate) once a frame: True when a poll is due (POLLS_PER_S a second);
    poll(...) then reads and keeps the rows."""

    def __init__(self, index=0, nvml=None):
        self.nvml = nvml if nvml is not None else Nvml(index)
        self.drops, self.hot_until = 0, -1
        self.rows, self.rev, self.card, self.source = {}, 0, None, ''
        self._last = None  # the frame of the last poll

    def set_index(self, index):
        """GPU Index changed: the next poll opens that card."""
        index = max(0, int(index))
        if index != self.nvml.index:
            n = self.nvml
            self.nvml = Nvml(index, n._paths, n._loader, n._isfile)
            self._last = None

    def tick(self, frame, dropped, rate):
        if dropped:
            self.drops += int(dropped)
            self.hot_until = frame + int(DROP_HOT_S * (rate or 60))
        step = max(1, int(rate or 60) // POLLS_PER_S)
        return self._last is None or frame - self._last >= step or frame < self._last

    def reset_drops(self, frame):
        self.drops, self.hot_until = 0, -1
        self._last = None  # the strip shows it at the next tick

    def poll(self, frame, rate, perf, fallback):
        """Read the card (or `fallback()`: {used_mb, total_mb, temp}, asked only without nvml) and `perf()`
        ({msec, fps, ram_mb}); keep the rows. Returns the keys whose cell changed."""
        self._last = frame
        nv = self.nvml
        if nv.open():
            card, self.source, name = nv.read(), 'nvml', nv.name
        else:
            f = fallback() or {}
            used, total = f.get('used_mb'), f.get('total_mb')
            card = {'load': None, 'power': None, 'temp': f.get('temp') or None,
                    'used': used / 1024.0 if used is not None else None,
                    'total': total / 1024.0 if total is not None else None}
            self.source, name = 'td', 'GPU %d' % nv.index
        new = rows(name, card, perf() or {}, rate, self.drops, frame < self.hot_until)
        changed = [k for k in KEYS if self.rows.get(k) != new[k]]
        self.rows = new
        self.card = {'name': name, 'source': self.source, 'loadPct': card['load'],
                     'vramUsedGb': None if card['used'] is None else round(card['used'], 3),
                     'vramTotalGb': None if card['total'] is None else round(card['total'], 3),
                     'tempC': card['temp'], 'powerW': None if card['power'] is None else round(card['power'], 1)}
        if changed:
            self.rev += 1
        return changed
