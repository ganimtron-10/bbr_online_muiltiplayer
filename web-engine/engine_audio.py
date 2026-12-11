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


def audio_pages(headers, packets, samples):
    if sum(len(packet) // 255 + 1 for packet in packets) <= 255:
        return page(2, 4, samples, packets)

    from fsb5.vorbis import VorbisInfo, VorbisComment, rebuild_setup_header, vorbis

    info, comment = VorbisInfo(), VorbisComment()
    for index, data in enumerate(headers):
        packet = rebuild_setup_header(data)
        packet.b_o_s = int(index == 0)
        packet.packetno = index
        vorbis.vorbis_synthesis_headerin(info, comment, packet)
    pages = bytearray()
    batch = []
    sequence, used, granule, previous = 2, 0, 0, 0
    for data in packets:
        count = len(data) // 255 + 1
        if used + count > 255:
            pages.extend(page(sequence, 0, granule, batch))
            sequence += 1
            batch, used = [], 0
        block = vorbis.vorbis_packet_blocksize(info, rebuild_setup_header(data))
        if previous:
            granule += (previous + block) // 4
        previous = block
        batch.append(data)
        used += count
    pages.extend(page(sequence, 4, samples, batch))
    return pages


def engine_clips(event):
    bands = ("idle", "onlow", "onmid", "onhigh", "offlow", "offmid", "offhigh")
    name = event.rsplit("/", 1)[-1]
    if name == "Jet":
        files = ["Jet_wine", "Jet_Med_freq", "Jet_burner", "Jet_burner",
                 "Jet_wine", "Jet_Med_freq", "Jet_Med_freq"]
    else:
        prefix = {"V8_Muscle": "v8muscle", "F1_V12": "f1v12", "V10_Viper": "viper"}.get(name, name.lower())
        samples = list(bands)
        if prefix in ("v8muscle", "f1v12"):
            samples[1:3] = ["onverylow", "onlow"]
            samples[4:6] = ["offverylow", "offlow"]
        elif prefix == "viper":
            samples[4] = "offverylow"
        files = [prefix + "_" + band for band in samples]
    return dict(zip(bands, files))


def extract_race_audio(assets, library, out, recordings):
    bank = assets.read("VuAudioBankAsset/Master")
    samples = fsb5.FSB5(bank[bank.index(b"FSB5") :]).samples
    names = set(recordings)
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
            + audio_pages((ident, comment, setup), packets, sample.samples)
        )
        (out / (sample.name + ".ogg")).write_bytes(stream)
        names.remove(sample.name)
    if names:
        raise ValueError(f"Missing race recordings: {sorted(names)}")
