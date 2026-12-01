"""
What Windows itself says about the USB bus, read-only: for "Camera not found" to come with evidence.

Three questions, none of which opens a device or writes anything:

  - `present_usb_devices()`: what is plugged in right now (SetupAPI, the same list Device Manager shows).
  - `orbbec_history()`: has Windows EVER enumerated a device with Orbbec's vendor id (the registry's
    record of every USB device this machine has seen).
  - `metadata_state()`: has the one-time UVC metadata registration been done for the camera's
    interfaces. Until it has, Windows withholds frame metadata and the SDK's device timestamps are
    not to be trusted. Registering needs an administrator and writes HKLM
    (pyorbbecsdk/shared/setup_env.py does it); this module only READS those keys, and the daemon
    stamps frames on its own clock either way.

Every function returns None (not an exception) when Windows will not answer, and an empty result
on any other platform.
"""
from __future__ import annotations

import re
import sys

ORBBEC_VID = "2BC5"
_VIDPID = re.compile(r"VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})")
#: The two device-interface classes Orbbec's own registration script walks (KSCATEGORY_CAPTURE and
#: the sensor-camera class), from pyorbbecsdk/shared/obsensor_metadata_win10.ps1.
_METADATA_CLASSES = ("{e5323777-f976-4f5b-9b55-b94699c46e44}", "{65E8773D-8F56-11D0-A3B9-00A0C9223196}")
_CAMERA_CLASSES = ("camera", "image")


def present_usb_devices() -> list[dict] | None:
    """Every USB device present now: {instance, description, class, vid, pid}. None when SetupAPI fails."""
    if sys.platform != "win32":
        return []
    try:
        import ctypes
        from ctypes import wintypes

        class Guid(ctypes.Structure):
            _fields_ = [("a", wintypes.DWORD), ("b", wintypes.WORD), ("c", wintypes.WORD), ("d", ctypes.c_ubyte * 8)]

        class DevInfoData(ctypes.Structure):
            _fields_ = [("cbSize", wintypes.DWORD), ("ClassGuid", Guid), ("DevInst", wintypes.DWORD),
                        ("Reserved", ctypes.c_void_p)]

        api = ctypes.WinDLL("setupapi", use_last_error=True)
        api.SetupDiGetClassDevsW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR, wintypes.HWND, wintypes.DWORD]
        api.SetupDiGetClassDevsW.restype = ctypes.c_void_p
        api.SetupDiEnumDeviceInfo.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DevInfoData)]
        api.SetupDiEnumDeviceInfo.restype = wintypes.BOOL
        api.SetupDiGetDeviceInstanceIdW.argtypes = [ctypes.c_void_p, ctypes.POINTER(DevInfoData), wintypes.LPWSTR,
                                                    wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
        api.SetupDiGetDeviceInstanceIdW.restype = wintypes.BOOL
        api.SetupDiGetDeviceRegistryPropertyW.argtypes = [ctypes.c_void_p, ctypes.POINTER(DevInfoData), wintypes.DWORD,
                                                          ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p,
                                                          wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
        api.SetupDiGetDeviceRegistryPropertyW.restype = wintypes.BOOL
        api.SetupDiDestroyDeviceInfoList.argtypes = [ctypes.c_void_p]
        api.SetupDiDestroyDeviceInfoList.restype = wintypes.BOOL

        digcf_present, digcf_allclasses = 0x2, 0x4
        spdrp_devicedesc, spdrp_class, spdrp_friendlyname = 0x0, 0x7, 0xC
        handle = api.SetupDiGetClassDevsW(None, "USB", None, digcf_present | digcf_allclasses)
        if not handle or handle == ctypes.c_void_p(-1).value:
            return None

        def prop(data: DevInfoData, which: int) -> str:
            buf = ctypes.create_unicode_buffer(512)
            ok = api.SetupDiGetDeviceRegistryPropertyW(handle, ctypes.byref(data), which, None, buf,
                                                       ctypes.sizeof(buf), None)
            return buf.value if ok else ""

        out: list[dict] = []
        try:
            index = 0
            while True:
                data = DevInfoData()
                data.cbSize = ctypes.sizeof(DevInfoData)
                if not api.SetupDiEnumDeviceInfo(handle, index, ctypes.byref(data)):
                    break
                index += 1
                ident = ctypes.create_unicode_buffer(512)
                if not api.SetupDiGetDeviceInstanceIdW(handle, ctypes.byref(data), ident, 512, None):
                    continue
                m = _VIDPID.search(ident.value)
                out.append({
                    "instance": ident.value,
                    "description": prop(data, spdrp_friendlyname) or prop(data, spdrp_devicedesc),
                    "class": prop(data, spdrp_class),
                    "vid": m.group(1).upper() if m else "",
                    "pid": m.group(2).upper() if m else "",
                })
        finally:
            api.SetupDiDestroyDeviceInfoList(handle)
        return out
    except Exception:
        return None


def orbbec_history() -> list[str] | None:
    """Every Orbbec VID/PID Windows has ever enumerated on this machine, e.g. ['VID_2BC5&PID_0800']. Read-only."""
    if sys.platform != "win32":
        return []
    try:
        import winreg

        found: list[str] = []
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Enum\USB") as root:
            i = 0
            while True:
                try:
                    name = winreg.EnumKey(root, i)
                except OSError:
                    break
                i += 1
                if name.upper().startswith(f"VID_{ORBBEC_VID}"):
                    found.append(name.upper())
        return sorted(set(found))
    except Exception:
        return None


def metadata_state() -> dict | None:
    """
    {interfaces, registered, missing: [...]} for every Orbbec UVC interface Windows knows.
    `registered` counts interfaces whose `MetadataBufferSizeInKB0` is set. Read-only.
    """
    if sys.platform != "win32":
        return {"interfaces": 0, "registered": 0, "missing": []}
    try:
        import winreg

        interfaces = 0
        registered = 0
        missing: list[str] = []
        base = r"SYSTEM\CurrentControlSet\Control\DeviceClasses"
        for guid in _METADATA_CLASSES:
            try:
                root = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, f"{base}\\{guid}")
            except OSError:
                continue
            with root:
                i = 0
                while True:
                    try:
                        sub = winreg.EnumKey(root, i)
                    except OSError:
                        break
                    i += 1
                    try:
                        with winreg.OpenKey(root, sub) as key:
                            instance = str(winreg.QueryValueEx(key, "DeviceInstance")[0])
                    except OSError:
                        continue
                    if f"VID_{ORBBEC_VID}" not in instance.upper():
                        continue
                    interfaces += 1
                    try:
                        with winreg.OpenKey(root, sub + r"\#global\Device Parameters") as params:
                            value = winreg.QueryValueEx(params, "MetadataBufferSizeInKB0")[0]
                    except OSError:
                        value = 0
                    if value:
                        registered += 1
                    else:
                        missing.append(instance)
        return {"interfaces": interfaces, "registered": registered, "missing": missing}
    except Exception:
        return None


def metadata_sentence(state: dict | None = None) -> str:
    """One clause for the systems check: whether UVC metadata is registered."""
    state = metadata_state() if state is None else state
    if state is None:
        return "UVC metadata registration unreadable"
    if state["interfaces"] == 0:
        return "UVC metadata: no Orbbec interface registered with Windows yet"
    if state["registered"] == state["interfaces"]:
        return f"UVC metadata registered on all {state['interfaces']} interfaces"
    return (f"UVC metadata registered on {state['registered']} of {state['interfaces']} interfaces "
            "(device timestamps unreliable until setup_env.py is run as administrator; the daemon uses its own clock)")


def bus_summary() -> str:
    """A sentence for 'Camera not found': what IS on the bus, and whether Windows has ever seen an Orbbec device."""
    present = present_usb_devices()
    history = orbbec_history()
    parts: list[str] = []
    if present is None:
        parts.append("the USB bus could not be read")
    else:
        orbbec = [d for d in present if d["vid"] == ORBBEC_VID]
        if orbbec:
            ids = ", ".join(sorted({f"{d['vid']}:{d['pid']}" for d in orbbec}))
            parts.append(f"Windows sees an Orbbec device on the bus ({ids}) but the SDK did not list it")
        else:
            parts.append(f"{len(present)} USB devices present, none with Orbbec's vendor id {ORBBEC_VID}")
        cameras = sorted({d["description"] for d in present
                          if d["class"].lower() in _CAMERA_CLASSES and d["vid"] != ORBBEC_VID and d["description"]})
        if cameras:
            parts.append("other cameras present and not opened: " + ", ".join(cameras))
    if history is None:
        parts.append("the device history could not be read")
    elif history:
        parts.append("Windows has enumerated an Orbbec device before: " + ", ".join(history))
    else:
        parts.append("Windows has never enumerated an Orbbec device on this machine")
    return "; ".join(parts)
