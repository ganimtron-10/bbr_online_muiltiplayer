"""Build an import-free WASM module of Beach Buggy Racing engine routines."""

import argparse
import hashlib
import io
from pathlib import Path
import struct
from zipfile import ZipFile

from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB
from elftools.elf.elffile import ELFFile
from wasmtime import wat2wasm


LIBRARY_HASH = "3596b5f5be1aa43dcd513a1170cacced7c55e9b41774567671f6088b7440b5fc"
FUNCTIONS = {
    "_ZNK13VuTrackSector20pointAlongRacingLineEfR9VuVector3": ("pointAlongRacingLine", False),
    "_ZNK11VuCarEntity18getMaxForwardSpeedEv": ("getMaxForwardSpeed", True),
}
ARITHMETIC = {"vsub.f32": "f32.sub", "vmul.f32": "f32.mul", "vadd.f32": "f32.add"}


def lift(symbol, section, decoder, export, returns_value):
    start = symbol["st_value"] & ~1
    offset = start - section["sh_addr"]
    code = section.data()[offset:offset + symbol["st_size"]]
    body = []
    registers = set()
    for ins in decoder.disasm(code, start):
        op = ins.mnemonic
        args = ins.operands
        if op == "bx" and ins.op_str == "lr":
            break
        dest = ins.reg_name(args[0].reg)
        registers.add(dest)
        if op in ("vldr", "ldr.w", "vstr"):
            mem = args[1].mem
            base = ins.reg_name(mem.base)
            if base == "pc":
                literal = ((ins.address + 4) & ~3) + mem.disp
                bits, = struct.unpack_from("<I", code, literal - start)
                value = f"(f32.reinterpret_i32 (i32.const {bits}))"
            else:
                address = f"offset={mem.disp} (local.get ${base})"
                if op == "vstr":
                    body.append(f"(f32.store {address} (local.get ${dest}))")
                    continue
                load = "f32.load" if op == "vldr" else "i32.load"
                value = f"({load} {address})"
        elif op == "vmov.f32":
            value = f"(f32.const {args[1].fp})"
        elif op == "vmov":
            src = ins.reg_name(args[1].reg)
            cast = "f32.reinterpret_i32" if dest.startswith("s") else "i32.reinterpret_f32"
            value = f"({cast} (local.get ${src}))"
        elif op in ARITHMETIC:
            left, right = (ins.reg_name(arg.reg) for arg in args[1:])
            value = f"({ARITHMETIC[op]} (local.get ${left}) (local.get ${right}))"
        else:
            raise ValueError(f"{export}: unsupported {op} at {ins.address:#x}")
        body.append(f"(local.set ${dest} {value})")
    else:
        raise ValueError(f"{export}: missing return")
    params = ["r0"] if returns_value else ["r0", "r1", "r2"]
    header = f'(func (export "{export}") ' + " ".join(f"(param ${r} i32)" for r in params)
    if returns_value:
        header += " (result i32)"
        body.append("(local.get $r0)")
    locals_ = [f"(local ${r} {'f32' if r.startswith('s') else 'i32'})"
               for r in sorted(registers.difference(params))]
    return "\n".join([header, *locals_, *body, ")"])


def compile_apk(apk, out):
    with ZipFile(apk) as archive:
        image = archive.read("lib/armeabi-v7a/libPurple.so")
    if hashlib.sha256(image).hexdigest() != LIBRARY_HASH:
        raise ValueError("Expected the ARMv7 engine from Beach Buggy Racing 1.2.22 (126)")
    elf = ELFFile(io.BytesIO(image))
    symbols = elf.get_section_by_name(".dynsym")
    decoder = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
    decoder.detail = True
    functions = []
    for symbol_name, (export, returns_value) in FUNCTIONS.items():
        symbol, = symbols.get_symbol_by_name(symbol_name)
        functions.append(lift(symbol, elf.get_section(symbol["st_shndx"]), decoder, export, returns_value))
    for filename in ("chassis_drag.wat", "ground_support.wat", "transmission.wat", "steering.wat"):
        functions.append(Path(__file__).with_name(filename).read_text())
    out.write_bytes(wat2wasm('(module (memory (export "memory") 1 1)\n' + "\n".join(functions) + ")"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    compile_apk(args.apk, args.output)
