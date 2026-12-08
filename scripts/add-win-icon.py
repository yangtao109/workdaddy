#!/usr/bin/env python3
"""Embed release/WorkDaddy.ico into the Go-built WorkDaddyLauncher.exe.

`go build -H=windowsgui` emits a PE with no .rsrc section, so Windows falls
back to the generic executable icon for the launcher itself and for every
shortcut that does not set IconLocation explicitly.  This tool appends a
resource section holding RT_ICON + RT_GROUP_ICON directly to the compiled PE.

It is deliberately a pure-Python file transformation: no rsrc, windres,
goversioninfo or Win32 API is needed, so it also works when build-win-zip.sh
is cross-compiling from macOS/Linux, and the existing
`go build ... ./scripts/windows-native/main.go` invocation stays unchanged.

Usage:
    python add-win-icon.py <launcher.exe> [icon.ico]
    python add-win-icon.py --verify <launcher.exe>
"""
from __future__ import annotations

import os
import struct
import sys

RT_ICON = 3
RT_GROUP_ICON = 14
LANG_NEUTRAL = 1033  # Windows picks the icon group regardless of UI language
DIR_FLAG = 0x80000000
SECTION_NAME = b".rsrc\x00\x00\x00"
SECTION_FLAGS = 0x40000040  # IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ


def align(value: int, granularity: int) -> int:
    return (value + granularity - 1) // granularity * granularity


def read_ico(path: str):
    data = open(path, "rb").read()
    if len(data) < 22:
        raise ValueError(f"not a valid ICO file: {path}")
    reserved, image_type, count = struct.unpack_from("<HHH", data, 0)
    if reserved != 0 or image_type != 1 or count < 1:
        raise ValueError(f"not a valid ICO file: {path}")
    entries = []
    for index in range(count):
        offset = 6 + 16 * index
        width, height, colors, reserved_byte, planes, bits, size, image_offset = \
            struct.unpack_from("<BBBBHHII", data, offset)
        blob = data[image_offset:image_offset + size]
        if len(blob) != size:
            raise ValueError(f"truncated ICO image #{index + 1}: {path}")
        entries.append((width, height, colors, reserved_byte, planes, bits, blob))
    return entries


def group_icon_data(entries) -> bytes:
    """GRPICONDIR + GRPICONDIRENTRY: the directory Windows looks up first."""
    out = bytearray(struct.pack("<HHH", 0, 1, len(entries)))
    for icon_id, (width, height, colors, reserved, planes, bits, blob) in enumerate(entries, 1):
        out += struct.pack("<BBBBHHIH", width, height, colors, reserved,
                           planes, bits, len(blob), icon_id)
    return bytes(out)


def build_resource_section(resources, base_rva: int) -> bytes:
    """Build a complete .rsrc payload whose data entries use absolute RVAs.

    resources: [(type_id, name_id, bytes), ...] in a stable order.
    """
    by_type = {}
    for type_id, name_id, data in resources:
        by_type.setdefault(type_id, []).append((name_id, data))
    types = sorted(by_type)

    def dir_size(count):
        return 16 + 8 * count

    cursor = dir_size(len(types))
    type_dir_at = {}
    for type_id in types:
        type_dir_at[type_id] = cursor
        cursor += dir_size(len(by_type[type_id]))

    lang_dir_at = {}
    for type_id in types:
        for name_id, _data in by_type[type_id]:
            lang_dir_at[(type_id, name_id)] = cursor
            cursor += dir_size(1)

    data_entry_at = {}
    for type_id, name_id, _data in resources:
        data_entry_at[(type_id, name_id)] = cursor
        cursor += 16

    cursor = align(cursor, 4)
    raw_at = {}
    for type_id, name_id, data in resources:
        raw_at[(type_id, name_id)] = cursor
        cursor += align(len(data), 4)

    buf = bytearray(cursor)

    def put_dir_header(offset, count):
        struct.pack_into("<IIHHHH", buf, offset, 0, 0, 0, 0, 0, count)

    def put_entry(offset, name, target, is_dir):
        struct.pack_into("<II", buf, offset, name,
                         target | (DIR_FLAG if is_dir else 0))

    put_dir_header(0, len(types))
    for index, type_id in enumerate(types):
        put_entry(16 + 8 * index, type_id, type_dir_at[type_id], True)

    for type_id in types:
        offset = type_dir_at[type_id]
        put_dir_header(offset, len(by_type[type_id]))
        for index, (name_id, _data) in enumerate(by_type[type_id]):
            put_entry(offset + 16 + 8 * index, name_id,
                      lang_dir_at[(type_id, name_id)], True)

    for type_id in types:
        for name_id, _data in by_type[type_id]:
            offset = lang_dir_at[(type_id, name_id)]
            put_dir_header(offset, 1)
            put_entry(offset + 16, LANG_NEUTRAL,
                      data_entry_at[(type_id, name_id)], False)

    for type_id, name_id, data in resources:
        offset = data_entry_at[(type_id, name_id)]
        raw = raw_at[(type_id, name_id)]
        struct.pack_into("<IIII", buf, offset, base_rva + raw, len(data), 0, 0)
        buf[raw:raw + len(data)] = data

    return bytes(buf)


def pe_layout(data: bytes) -> dict:
    if data[:2] != b"MZ":
        raise ValueError("not a PE file (missing MZ signature)")
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe:pe + 4] != b"PE\x00\x00":
        raise ValueError("not a PE file (missing PE signature)")
    nsec = struct.unpack_from("<H", data, pe + 6)[0]
    opt_size = struct.unpack_from("<H", data, pe + 20)[0]
    opt = pe + 24
    magic = struct.unpack_from("<H", data, opt)[0]
    if magic != 0x20B:
        raise ValueError("only PE32+ (x64) launchers are supported")
    dd_off = opt + 112
    sect_off = opt + opt_size
    sections = []
    for index in range(nsec):
        offset = sect_off + 40 * index
        virtual_size, virtual_address, raw_size, raw_pointer = \
            struct.unpack_from("<IIII", data, offset + 8)
        sections.append({"vsize": virtual_size, "va": virtual_address,
                         "rawsize": raw_size, "ptr": raw_pointer})
    resource_rva, resource_size = struct.unpack_from("<II", data, dd_off + 16)
    return {
        "pe": pe, "opt": opt, "nsec": nsec, "sect_off": sect_off,
        "dd_off": dd_off, "sections": sections,
        "sect_align": struct.unpack_from("<I", data, opt + 32)[0],
        "file_align": struct.unpack_from("<I", data, opt + 36)[0],
        "size_of_headers": struct.unpack_from("<I", data, opt + 60)[0],
        "resource_rva": resource_rva, "resource_size": resource_size,
    }


def rva_to_offset(data: bytes, layout: dict, rva: int) -> int:
    for section in layout["sections"]:
        span = max(section["vsize"], section["rawsize"])
        if section["va"] <= rva < section["va"] + span:
            return section["ptr"] + (rva - section["va"])
    raise ValueError(f"RVA 0x{rva:X} is not mapped by any section")


def resource_types(data: bytes) -> dict:
    """Return {type_id: resource_count} for an existing .rsrc directory."""
    layout = pe_layout(data)
    if not layout["resource_rva"]:
        return {}
    base = rva_to_offset(data, layout, layout["resource_rva"])
    count = struct.unpack_from("<H", data, base + 14)[0]
    result = {}
    for index in range(count):
        type_id, target = struct.unpack_from("<II", data, base + 16 + 8 * index)
        if not target & DIR_FLAG:
            continue
        type_dir = rva_to_offset(data, layout, layout["resource_rva"] + (target & ~DIR_FLAG))
        result[type_id] = struct.unpack_from("<H", data, type_dir + 14)[0]
    return result


def embed(exe_path: str, ico_path: str) -> None:
    original = open(exe_path, "rb").read()
    layout = pe_layout(original)
    existing = resource_types(original)
    if existing.get(RT_GROUP_ICON):
        print(f"add-win-icon: {exe_path} already has an icon group, nothing to do")
        return
    if layout["resource_rva"]:
        raise SystemExit("add-win-icon: exe has a .rsrc without an icon group; refusing to append")

    entries = read_ico(ico_path)
    resources = [(RT_ICON, index, entry[6]) for index, entry in enumerate(entries, 1)]
    resources.append((RT_GROUP_ICON, 1, group_icon_data(entries)))

    last = layout["sections"][-1]
    new_rva = align(last["va"] + max(last["vsize"], last["rawsize"]),
                    layout["sect_align"])
    rsrc = build_resource_section(resources, new_rva)
    raw_size = align(len(rsrc), layout["file_align"])
    raw_pointer = align(len(original), layout["file_align"])
    section_end = layout["sect_off"] + layout["nsec"] * 40
    if section_end + 40 > layout["size_of_headers"]:
        raise SystemExit("add-win-icon: no room for another section header")

    out = bytearray(original)
    out += bytes(raw_pointer - len(original))
    out += rsrc
    out += bytes(raw_size - len(rsrc))

    struct.pack_into("<H", out, layout["pe"] + 6, layout["nsec"] + 1)
    struct.pack_into("<8sIIIIIIHHI", out, section_end, SECTION_NAME,
                     len(rsrc), new_rva, raw_size, raw_pointer,
                     0, 0, 0, 0, SECTION_FLAGS)
    struct.pack_into("<I", out, layout["opt"] + 56,
                     align(new_rva + len(rsrc), layout["sect_align"]))
    struct.pack_into("<II", out, layout["dd_off"] + 16, new_rva, len(rsrc))
    struct.pack_into("<I", out, layout["opt"] + 64, 0)  # stale checksum

    with open(exe_path, "wb") as handle:
        handle.write(out)
    print(f"add-win-icon: embedded {len(entries)} icon sizes into {exe_path}")

    verify(exe_path, required=True)


def verify(exe_path: str, required: bool = False) -> bool:
    data = open(exe_path, "rb").read()
    types = resource_types(data)
    icons = types.get(RT_ICON, 0)
    groups = types.get(RT_GROUP_ICON, 0)
    ok = icons > 0 and groups > 0
    print(f"add-win-icon: verify {exe_path}: RT_ICON={icons}, RT_GROUP_ICON={groups}")
    if not ok and required:
        raise SystemExit("add-win-icon: icon resources are missing after embedding")
    return ok


def main(argv) -> int:
    if len(argv) >= 3 and argv[1] == "--verify":
        return 0 if verify(argv[2]) else 1
    if len(argv) < 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    exe_path = os.path.abspath(argv[1])
    ico_path = os.path.abspath(argv[2]) if len(argv) > 2 else os.path.join(
        os.path.dirname(os.path.dirname(exe_path)), "WorkDaddy.ico")
    if not os.path.isfile(exe_path):
        raise SystemExit(f"add-win-icon: missing launcher: {exe_path}")
    if not os.path.isfile(ico_path):
        raise SystemExit(f"add-win-icon: missing icon: {ico_path}")
    embed(exe_path, ico_path)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
