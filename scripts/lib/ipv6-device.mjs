// TEST-ONLY: a device with no IPv4 address that has a name already. It hears and answers multicast DNS
// over IPv6 alone, as such a device does (scripts/test-installer.sh, private-ca).
//
//   node ipv6-device.mjs <interface> <its IPv6 address, with a ::> <name>.local
import { createSocket } from "node:dgram";

const [device, address, name] = process.argv.slice(2);
const u16 = (value) => Buffer.from([value >> 8, value & 255]);
const nameBytes = Buffer.concat([
  ...name.split(".").map((label) => Buffer.from([label.length, ...Buffer.from(label)])),
  Buffer.from([0]),
]);
const [before, after] = address.split("::").map((part) =>
  part
    .split(":")
    .filter(Boolean)
    .map((group) => Number.parseInt(group, 16)),
);
const zeros = Array(8 - before.length - after.length).fill(0);
const AAAA = 28;
// One answer: the name's address, for two minutes.
const answer = Buffer.concat([
  ...[0, 0x8400, 0, 1, 0, 0].map(u16),
  ...[nameBytes, u16(AAAA), u16(0x8001), u16(0), u16(120), u16(16)],
  ...[...before, ...zeros, ...after].map(u16),
]);

const socket = createSocket({ ipv6Only: true, reuseAddr: true, type: "udp6" });
socket.bind(5353, `ff02::fb%${device}`, () => {
  socket.addMembership("ff02::fb", `::%${device}`);
  socket.setMulticastInterface(`::%${device}`);
  socket.setMulticastLoopback(true);
  console.log("ready");
});
socket.on("message", (bytes) => {
  const question = bytes.length > 12 && (bytes[2] & 0x80) === 0;
  if (question && bytes.includes(nameBytes)) {
    socket.send(answer, 5353, `ff02::fb%${device}`);
  }
});
