"""Wrap short FMOD Vorbis recordings in browser-readable Ogg pages."""

import struct
import zlib

import fsb5


def page(sequence, flags, granule, packets):
    segments = []
    for packet in packets:
        whole, tail = divmod(len(packet), 255)
        segments.extend([255] * whole + [tail])
    header = struct.pack(
        "<4sBBQIIIB", b"OggS", 0, flags, granule, 1, sequence, 0, len(segments)
    )
    data = bytearray(header + bytes(segments) + b"".join(packets))
    crc = 0
    for byte in data:
        crc ^= byte << 24
        for _ in range(8):
            crc = ((crc << 1) ^ (0x04C11DB7 if crc >> 31 else 0)) & 0xFFFFFFFF
    struct.pack_into("<I", data, 22, crc)
    return data


def extract_race_audio(assets, library, out, event, ability_sounds):
    bank = assets.read("VuAudioBankAsset/Master")
    samples = fsb5.FSB5(bank[bank.index(b"FSB5") :]).samples
    prefix = event.split("/")[-1].lower()
    names = {
        prefix + "_" + suffix
        for suffix in (
            "idle",
            "onlow",
            "onmid",
            "onhigh",
            "offlow",
            "offmid",
            "offhigh",
        )
    }
    names.update(ability_sounds)
    for sample in samples:
        if sample.name not in names:
            continue
        checksum = sample.metadata[fsb5.MetadataChunkType.VORBISDATA].crc32
        record = library.index(struct.pack("<I", checksum))
        address, size = struct.unpack_from("<II", library, record - 8)
        setup = library[address : address + size]
        if not setup.startswith(b"\x05vorbis") or zlib.crc32(setup) != checksum:
            raise ValueError(f"Invalid Vorbis setup for {sample.name}")
        ident = b"\x01vorbis" + struct.pack(
            "<IBI3iBB", 0, sample.channels, sample.frequency, 0, 0, 0, 0xB8, 1
        )
        comment = b"\x03vorbis" + struct.pack("<IIB", 0, 0, 1)
        offset = 0
        packets = []
        while offset + 2 <= len(sample.data):
            (size,) = struct.unpack_from("<H", sample.data, offset)
            offset += 2
            if not size:
                break
            if offset + size > len(sample.data):
                raise ValueError(f"Truncated Vorbis packet in {sample.name}")
            packets.append(sample.data[offset : offset + size])
            offset += size
        stream = (
            page(0, 2, 0, [ident])
            + page(1, 0, 0, [comment, setup])
            + page(2, 4, sample.samples, packets)
        )
        (out / (sample.name + ".ogg")).write_bytes(stream)
        names.remove(sample.name)
    if names:
        raise ValueError(f"Missing race recordings: {sorted(names)}")
