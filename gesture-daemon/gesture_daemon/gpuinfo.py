"""
Which graphics adapters Windows has, read from DXGI: so "running on the GPU" can name one.

Read-only. It creates a DXGI factory, lists the adapters, and lets go. It opens no device and
changes nothing. Software adapters (the Basic Render Driver) are left out.

LiteRT does not say which adapter its GPU accelerator took. So the systems check names an adapter
only when there is exactly ONE hardware adapter, because then it can be no other; with several it
lists them and says it cannot tell.
"""
from __future__ import annotations

import sys


def hardware_adapters() -> list[str]:
    """Descriptions of the hardware graphics adapters, in DXGI's order. Empty when DXGI will not answer."""
    if sys.platform != "win32":
        return []
    try:
        import ctypes
        from ctypes import wintypes

        class Guid(ctypes.Structure):
            _fields_ = [("a", wintypes.DWORD), ("b", wintypes.WORD), ("c", wintypes.WORD), ("d", ctypes.c_ubyte * 8)]

        class Luid(ctypes.Structure):
            _fields_ = [("low", wintypes.DWORD), ("high", wintypes.LONG)]

        class Desc1(ctypes.Structure):
            _fields_ = [("Description", wintypes.WCHAR * 128), ("VendorId", wintypes.UINT), ("DeviceId", wintypes.UINT),
                        ("SubSysId", wintypes.UINT), ("Revision", wintypes.UINT), ("DedicatedVideoMemory", ctypes.c_size_t),
                        ("DedicatedSystemMemory", ctypes.c_size_t), ("SharedSystemMemory", ctypes.c_size_t),
                        ("AdapterLuid", Luid), ("Flags", wintypes.UINT)]

        # IID_IDXGIFactory1 {770aae78-f26f-4dba-a829-253c83d1b387}
        iid = Guid(0x770AAE78, 0xF26F, 0x4DBA, (ctypes.c_ubyte * 8)(0xA8, 0x29, 0x25, 0x3C, 0x83, 0xD1, 0xB3, 0x87))
        dxgi = ctypes.WinDLL("dxgi")
        dxgi.CreateDXGIFactory1.argtypes = [ctypes.POINTER(Guid), ctypes.POINTER(ctypes.c_void_p)]
        dxgi.CreateDXGIFactory1.restype = ctypes.c_long
        factory = ctypes.c_void_p()
        if dxgi.CreateDXGIFactory1(ctypes.byref(iid), ctypes.byref(factory)) != 0 or not factory:
            return []

        def method(obj: ctypes.c_void_p, index: int, restype, *argtypes):
            vtable = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
            return ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)(vtable[index])

        release_index, enum_adapters1, get_desc1 = 2, 12, 10
        names: list[str] = []
        try:
            i = 0
            while i < 16:
                adapter = ctypes.c_void_p()
                hr = method(factory, enum_adapters1, ctypes.c_long, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p))(
                    factory, i, ctypes.byref(adapter))
                i += 1
                if hr != 0 or not adapter:
                    break
                try:
                    desc = Desc1()
                    if method(adapter, get_desc1, ctypes.c_long, ctypes.POINTER(Desc1))(adapter, ctypes.byref(desc)) == 0:
                        if not desc.Flags & 0x2:                 # DXGI_ADAPTER_FLAG_SOFTWARE
                            names.append(desc.Description.strip())
                finally:
                    method(adapter, release_index, wintypes.ULONG)(adapter)
        finally:
            method(factory, release_index, wintypes.ULONG)(factory)
        return names
    except Exception:
        return []


def direct3d12_loaded() -> bool:
    """True when d3d12.dll is loaded in this process: the GPU accelerator went through Direct3D 12."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        k = ctypes.WinDLL("kernel32")
        k.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
        k.GetModuleHandleW.restype = wintypes.HMODULE
        return bool(k.GetModuleHandleW("d3d12.dll"))
    except Exception:
        return False


def gpu_detail() -> str:
    """The words that go in brackets after "on GPU". Empty when nothing can be said."""
    adapters = hardware_adapters()
    api = "Direct3D 12" if direct3d12_loaded() else ""
    if len(adapters) == 1:
        return ", ".join(x for x in (adapters[0], api) if x)
    if adapters:
        listed = "adapters present: " + ", ".join(adapters) + "; the runtime does not say which it took"
        return "; ".join(x for x in (api, listed) if x)
    return api
