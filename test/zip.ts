import { crc32, deflateRawSync } from 'node:zlib';

/** A second, independent ZIP writer, so the one under test is never its own proof. Mixes stored and compressed parts. */
export function zip(files: Record<string, string | Buffer>) {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  Object.entries(files).forEach(([name, content], index) => {
    const raw = Buffer.from(content), packed = index % 2 ? raw : deflateRawSync(raw), label = Buffer.from(name);
    const fields = Buffer.alloc(26);
    [[20, 0], [0x0800, 2], [index % 2 ? 0 : 8, 4], [0x6000, 6], [0x5921, 8], [label.length, 22]].forEach(([value, at]) => fields.writeUInt16LE(value, at));
    fields.writeUInt32LE(crc32(raw), 10); fields.writeUInt32LE(packed.length, 14); fields.writeUInt32LE(raw.length, 18);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(offset, 10);
    local.push(Buffer.from('PK\x03\x04', 'latin1'), fields, label, packed);
    central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), fields, tail, label);
    offset += 30 + label.length + packed.length;
  });
  const directory = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
