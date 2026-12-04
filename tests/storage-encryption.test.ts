import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The storage-encryption check, deploy/scripts/storage-encryption.sh (ADR 0102 §16, slice S10a; ADR
 * 0103 §3), on fixture hosts: a /proc, /sys and /dev built for each case under a directory the script
 * reads instead of the host's, with stand-ins for `dmsetup`, `zfs` and `zpool`. Its behaviour on a real
 * kernel, with real dm-crypt, loop devices and mounts, is proved by
 * scripts/test-storage-encryption-host.sh (CI `storage-encryption`).
 *
 * The rules under test: a location is `detected` only on evidence of encryption all the way down; a
 * child is never taken to be encrypted because its parent is; and anything this check does not fully
 * understand is `cannot-be-confirmed`, never `detected`.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(repositoryRoot, "deploy", "scripts", "storage-encryption.sh");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

/** A tool from the system's own directories, never a wrapper earlier on this process's PATH. */
function systemTool(name: string): string {
  for (const directory of ["/usr/bin", "/bin", "/usr/local/bin"]) {
    const candidate = path.join(directory, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} is not installed`);
}

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

const bash = systemTool("bash");

// The commands the script uses, and nothing else: so a host's own dmsetup, zfs or zpool never stands
// in for a fixture's.
const tools = [
  "awk",
  "basename",
  "cat",
  "dirname",
  "grep",
  "paste",
  "realpath",
  "sha256sum",
  "sort",
  "tr",
];

type Bus =
  | "ata"
  | "iscsi"
  | "nvme-pcie"
  | "nvme-tcp"
  | "sas"
  | "unknown"
  | "usb"
  | "virtio"
  | "vmbus";

const busPaths: Record<Exclude<Bus, "nvme-pcie" | "nvme-tcp">, string> = {
  ata: "pci0000:00/0000:00:17.0/ata1/host0/target0:0:0/0:0:0:0/block",
  iscsi: "platform/host3/session1/target3:0:0/3:0:0:0/block",
  sas: "pci0000:00/0000:00:01.0/0000:01:00.0/host0/port-0:0/end_device-0:0/target0:0:0/0:0:0:0/block",
  unknown: "pci0000:00/0000:00:1f.2/host5/target5:0:0/5:0:0:0/block",
  usb: "pci0000:00/0000:00:14.0/usb1/1-1/1-1:1.0/host2/target2:0:0/2:0:0:0/block",
  virtio: "pci0000:00/0000:00:04.0/virtio1/block",
  vmbus: "LNXSYSTM:00/LNXSYBUS:00/ACPI0004:00/VMBUS:00/f8b3781a/host0/target0:0:0/0:0:0:0/block",
};

interface MountOptions {
  readonly devno?: string;
  readonly options?: string;
  readonly parent?: number;
  readonly source?: string;
}

/** A fixture host. Device numbers and kernel names are chosen by the caller, so a test can rename them. */
class Host {
  private readonly mountLines: string[] = [];
  private readonly swapLines: string[] = [];
  private nextMountId = 20;
  private nextMinor = 0;
  private hypervisor = false;
  private readonly dmTables = new Map<string, string>();
  private readonly zfsProperties = new Map<string, string>();
  private readonly pools = new Map<string, { fails: boolean; guid: string; list: string }>();
  private readonly commands = new Set<string>();

  constructor(readonly root: string) {}

  static async create(): Promise<Host> {
    const root = await mkdtemp(path.join(tmpdir(), "storage-encryption-"));
    scratch.push(root);
    return new Host(root);
  }

  private file(relative: string): string {
    return path.join(this.root, relative);
  }

  private async put(relative: string, content: string): Promise<void> {
    await mkdir(path.dirname(this.file(relative)), { recursive: true });
    await writeFile(this.file(relative), content);
  }

  private async link(relative: string, target: string): Promise<void> {
    const at = this.file(relative);
    await mkdir(path.dirname(at), { recursive: true });
    await symlink(path.relative(path.dirname(at), this.file(target)), at);
  }

  devno(major: number): string {
    this.nextMinor += 1;
    return `${major}:${this.nextMinor}`;
  }

  virtualMachine(): this {
    this.hypervisor = true;
    return this;
  }

  /** Registers a block device's directory under /sys/devices and every name the kernel gives it. */
  private async blockDevice(kname: string, directory: string, devno: string): Promise<void> {
    await mkdir(this.file(directory), { recursive: true });
    await this.put(`${directory}/dev`, `${devno}\n`);
    await this.link(`sys/class/block/${kname}`, directory);
    await this.link(`sys/dev/block/${devno}`, directory);
    await this.put(`dev/${kname}`, "");
  }

  /**
   * A disk. It reports a WWID or a serial number only when given one; `byId` is a /dev/disk/by-id
   * name, which the check never takes for an identifier.
   */
  async disk(
    kname: string,
    bus: Bus,
    options: { byId?: string; serial?: string; wwid?: string } = {},
  ): Promise<string> {
    const devno = this.devno(8);
    let directory: string;
    if (bus === "nvme-pcie" || bus === "nvme-tcp") {
      const controller = "sys/devices/pci0000:00/0000:00:1d.0/0000:3d:00.0/nvme/nvme0";
      await this.put(`${controller}/transport`, bus === "nvme-pcie" ? "pcie\n" : "tcp\n");
      directory = `${controller}/${kname}`;
      await this.link(`${directory}/device`, controller);
    } else {
      directory = `sys/devices/${busPaths[bus]}/${kname}`;
    }
    await this.blockDevice(kname, directory, devno);
    await this.link(`sys/block/${kname}`, directory);
    if (options.wwid !== undefined) await this.put(`${directory}/wwid`, `${options.wwid}\n`);
    if (options.serial !== undefined) await this.put(`${directory}/serial`, `${options.serial}\n`);
    if (options.byId !== undefined)
      await this.link(`dev/disk/by-id/${options.byId}`, `dev/${kname}`);
    return devno;
  }

  async partition(disk: string, number: number, partuuid?: string): Promise<string> {
    const kname = disk.startsWith("nvme") ? `${disk}p${number}` : `${disk}${number}`;
    const devno = this.devno(8);
    const { stdout } = await execFileAsync("realpath", [this.file(`sys/block/${disk}`)]);
    const directory = `${path.relative(this.root, stdout.trim())}/${kname}`;
    await this.blockDevice(kname, directory, devno);
    await this.put(`${directory}/partition`, `${number}\n`);
    if (partuuid !== undefined) await this.link(`dev/disk/by-partuuid/${partuuid}`, `dev/${kname}`);
    return kname;
  }

  /** A stacked device (device-mapper, md, loop, zram, bcache) with the devices beneath it. */
  async virtual(kname: string, beneath: readonly string[] = []): Promise<string> {
    const directory = `sys/devices/virtual/block/${kname}`;
    const devno = this.devno(kname.startsWith("dm-") ? 253 : kname.startsWith("md") ? 9 : 7);
    await this.blockDevice(kname, directory, devno);
    await this.link(`sys/block/${kname}`, directory);
    await mkdir(this.file(`${directory}/slaves`), { recursive: true });
    for (const slave of beneath)
      await this.link(`${directory}/slaves/${slave}`, `sys/class/block/${slave}`);
    return devno;
  }

  /** A device-mapper device: its table is what the `dmsetup` stand-in prints. */
  async dm(
    kname: string,
    name: string,
    table: string,
    beneath: readonly string[],
    uuid = "",
  ): Promise<string> {
    const devno = await this.virtual(kname, beneath);
    await this.put(`sys/devices/virtual/block/${kname}/dm/name`, `${name}\n`);
    await this.put(`sys/devices/virtual/block/${kname}/dm/uuid`, `${uuid}\n`);
    await this.link(`dev/mapper/${name}`, `dev/${kname}`);
    this.dmTables.set(name, table);
    this.commands.add("dmsetup");
    return devno;
  }

  async crypt(
    kname: string,
    name: string,
    beneath: string,
    uuid = `CRYPT-LUKS2-${name}`,
  ): Promise<string> {
    return this.dm(
      kname,
      name,
      `0 2048 crypt aes-xts-plain64 :64:logon:cryptsetup:x 0 /dev/${beneath} 32768\n`,
      [beneath],
      uuid,
    );
  }

  async linear(
    kname: string,
    name: string,
    beneath: string,
    uuid = `LVM-${name}`,
  ): Promise<string> {
    return this.dm(kname, name, `0 2048 linear /dev/${beneath} 2048\n`, [beneath], uuid);
  }

  async loop(kname: string, backingFile: string, offset = 0): Promise<string> {
    const devno = await this.virtual(kname);
    await this.put(`sys/devices/virtual/block/${kname}/loop/backing_file`, `${backingFile}\n`);
    await this.put(`sys/devices/virtual/block/${kname}/loop/offset`, `${offset}\n`);
    return devno;
  }

  async zram(kname: string, backing = "none"): Promise<string> {
    const devno = await this.virtual(kname);
    await this.put(`sys/devices/virtual/block/${kname}/backing_dev`, `${backing}\n`);
    return devno;
  }

  async fsUuid(kname: string, uuid: string): Promise<void> {
    await this.link(`dev/disk/by-uuid/${uuid}`, `dev/${kname}`);
  }

  async mdUuid(kname: string, uuid: string): Promise<void> {
    await this.link(`dev/disk/by-id/md-uuid-${uuid}`, `dev/${kname}`);
  }

  /**
   * A mounted btrfs filesystem: the devices the kernel can reach, under devices/, and every device the
   * filesystem has, under devinfo/ (one per member unless given; `missing` is one the kernel can't
   * reach, `none` a kernel too old to list them).
   */
  async btrfs(
    uuid: string,
    members: readonly string[],
    devinfo: "none" | readonly ("missing" | "present")[] = members.map(() => "present"),
  ): Promise<void> {
    await mkdir(this.file(`sys/fs/btrfs/${uuid}/devices`), { recursive: true });
    await mkdir(this.file("sys/fs/btrfs/features"), { recursive: true });
    for (const member of members) {
      await this.link(`sys/fs/btrfs/${uuid}/devices/${member}`, `sys/class/block/${member}`);
    }
    if (devinfo === "none") return;
    for (const [index, state] of devinfo.entries()) {
      await this.put(
        `sys/fs/btrfs/${uuid}/devinfo/${index + 1}/missing`,
        state === "missing" ? "1\n" : "0\n",
      );
    }
  }

  zfs(dataset: string, encryption: string, keystatus: string): this {
    this.zfsProperties.set(dataset, `${encryption}\n${keystatus}\n`);
    this.commands.add("zfs");
    this.commands.add("zpool");
    return this;
  }

  /**
   * A pool, as `zpool list -v -H -P` lists it: its own line, then a mirror of the given devices. A
   * device may be a group name (`logs`, `cache`) or what zpool shows for one it can't open. `fails`
   * makes the listing end with an error after it has printed.
   */
  zpool(
    pool: string,
    guid: string,
    devices: readonly string[],
    options: { fails?: boolean; withoutPoolLine?: boolean } = {},
  ): this {
    const list = [
      ...(options.withoutPoolLine
        ? []
        : [`${pool}\t100G\t1G\t99G\t-\t-\t0%\t1%\t1.00x\tONLINE\t-`]),
      "\tmirror-0\t100G\t1G\t99G\t-\t-\t0%\t1%\t-\tONLINE",
    ]
      .concat(devices.map((device) => `\t${device}\t-\t-\t-\t-\t-\t-\t-\t-\tONLINE`))
      .join("\n");
    this.pools.set(pool, { fails: options.fails === true, guid, list: `${list}\n` });
    this.commands.add("zfs");
    this.commands.add("zpool");
    return this;
  }

  withoutCommand(command: string): this {
    this.commands.delete(command);
    return this;
  }

  /** Mounts a filesystem; returns its mount ID, for a later mount over it. The point's directory is made. */
  async mount(point: string, type: string, options: MountOptions = {}): Promise<number> {
    const id = this.nextMountId++;
    const parent = options.parent ?? (id === 20 ? 1 : 20);
    const escaped = point.replace(/\\/gu, "\\134").replace(/ /gu, "\\040").replace(/\n/gu, "\\012");
    this.mountLines.push(
      `${id} ${parent} ${options.devno ?? `0:${100 + id}`} / ${escaped} rw,relatime shared:${id} - ${type} ${options.source ?? "none"} rw${options.options ? `,${options.options}` : ""}`,
    );
    await mkdir(this.file(point), { recursive: true });
    return id;
  }

  swap(filename: string, type: "file" | "partition"): this {
    this.swapLines.push(`${filename.replace(/ /gu, "\\040")}\t${type}\t1048572\t0\t-2`);
    return this;
  }

  async path(relative: string): Promise<void> {
    await mkdir(this.file(relative), { recursive: true });
  }

  async touch(relative: string): Promise<void> {
    await this.put(relative, "");
  }

  async symlinkTo(at: string, target: string): Promise<void> {
    await this.path(target);
    await this.link(at, target);
  }

  async containerMarker(): Promise<void> {
    await this.put(".dockerenv", "");
  }

  async withoutMountinfo(): Promise<void> {
    this.mountLines.length = 0;
  }

  /** Writes /proc and the stand-in commands, and runs the script. */
  async run(...locations: readonly (readonly [string, string])[]): Promise<Report> {
    await this.put("proc/self/mountinfo", this.mountLines.map((line) => `${line}\n`).join(""));
    await this.put(
      "proc/swaps",
      `Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n${this.swapLines.map((line) => `${line}\n`).join("")}`,
    );
    await this.put(
      "proc/cpuinfo",
      `processor\t: 0\nflags\t\t: fpu vme de pse tsc msr${this.hypervisor ? " hypervisor" : ""} sse2\n`,
    );
    for (const [name, table] of this.dmTables) await this.put(`.fixture/dm/${name}`, table);
    for (const [dataset, properties] of this.zfsProperties) {
      await this.put(`.fixture/zfs/${dataset.replaceAll("/", "%")}`, properties);
    }
    for (const [pool, { fails, guid, list }] of this.pools) {
      await this.put(`.fixture/zpool/${pool}/guid`, `${guid}\n`);
      await this.put(`.fixture/zpool/${pool}/list`, list);
      if (fails) await this.put(`.fixture/zpool/${pool}/list-fails`, "");
    }
    const bin = await mkdtemp(path.join(tmpdir(), "storage-encryption-bin-"));
    scratch.push(bin);
    for (const tool of tools) {
      await symlink(systemTool(tool), path.join(bin, tool));
    }
    // The last argument names the device, dataset or pool, as the script passes it.
    const stands = {
      dmsetup: [
        '[[ "$1" == table ]] || exit 1',
        "for last; do :; done",
        'f="$EKKLESIA_STORAGE_ENCRYPTION_ROOT/.fixture/dm/$last"',
        '[[ -f "$f" ]] && cat "$f"',
      ],
      zfs: [
        "for last; do :; done",
        'f="$EKKLESIA_STORAGE_ENCRYPTION_ROOT/.fixture/zfs/$(printf %s "$last" | tr / %)"',
        '[[ -f "$f" ]] && cat "$f"',
      ],
      zpool: [
        "for last; do :; done",
        'd="$EKKLESIA_STORAGE_ENCRYPTION_ROOT/.fixture/zpool/$last"',
        'case "$1" in get) cat "$d/guid" ;; list) cat "$d/list" && [[ ! -e "$d/list-fails" ]] ;; *) exit 1 ;; esac',
      ],
    } as const;
    for (const command of this.commands) {
      await writeFile(
        path.join(bin, command),
        `#!${bash}\n${stands[command as keyof typeof stands].join("\n")}\n`,
        {
          mode: 0o755,
        },
      );
    }
    const args = locations.flatMap(([id, location]) => ["--location", id, location]);
    const { stdout } = await execFileAsync(bash, [script, ...args], {
      env: { PATH: bin, EKKLESIA_STORAGE_ENCRYPTION_ROOT: this.root },
    });
    return parse(stdout);
  }
}

interface Location {
  readonly detail: string;
  readonly evidence: string;
  readonly identity: string;
  readonly result: string;
}

interface Report {
  readonly container: string;
  readonly lines: readonly string[];
  readonly locations: ReadonlyMap<string, Location>;
  readonly summary: string;
  readonly virtualization: string;
}

function parse(output: string): Report {
  const lines = output.split("\n").filter((line) => line !== "");
  expect(lines[0]).toBe("format\tekklesia-storage-encryption\t1");
  const host = lines[1]?.split("\t") ?? [];
  expect(host[0]).toBe("host");
  const evidence = new Map<string, string>();
  const locations = new Map<string, Location>();
  let summary = "";
  for (const line of lines.slice(2)) {
    const fields = line.split("\t");
    if (fields[0] === "evidence") {
      expect(fields).toHaveLength(3);
      evidence.set(fields[1] ?? "", fields[2] ?? "");
    } else if (fields[0] === "location") {
      expect(fields).toHaveLength(5);
      const [, id = "", result = "", detail = "", identity = ""] = fields;
      expect(locations.has(id)).toBe(false);
      locations.set(id, { detail, evidence: evidence.get(id) ?? "", identity, result });
    } else if (fields[0] === "summary") {
      expect(fields).toHaveLength(2);
      summary = fields[1] ?? "";
    } else {
      throw new Error(`unexpected line: ${line}`);
    }
  }
  return {
    container: host[2] ?? "",
    lines,
    locations,
    summary,
    virtualization: host[1] ?? "",
  };
}

function location(report: Report, id: string): Location {
  const found = report.locations.get(id);
  if (found === undefined) throw new Error(`no location ${id}`);
  return found;
}

/** A block device's device number, as a mount of it lists it. */
async function devnoOf(host: Host, kname: string): Promise<string> {
  return (await readFile(path.join(host.root, `sys/class/block/${kname}/dev`), "utf8")).trim();
}

/** A physical host whose root is ext4 on LUKS on a SATA partition, with the given UUIDs. */
async function encryptedRoot(host: Host, names = { disk: "sda", dm: "dm-0" }): Promise<void> {
  await host.disk(names.disk, "ata", { wwid: "naa.5000c500a1b2c3d4" });
  const partition = await host.partition(names.disk, 2, "6f1c-02");
  const devno = await host.crypt(
    names.dm,
    "luks-root",
    partition,
    "CRYPT-LUKS2-0a1b2c3d-luks-root",
  );
  await host.fsUuid(names.dm, "11111111-root");
  await host.mount("/", "ext4", { devno, source: "/dev/mapper/luks-root" });
}

/** A plain ext4 filesystem on a partition of a second SATA disk, mounted at the given point. */
async function plainDisk(host: Host, point: string, disk = "sdb"): Promise<void> {
  await host.disk(disk, "ata", { wwid: `naa.plain-${disk}` });
  const partition = await host.partition(disk, 1, `plain-${disk}-1`);
  const { stdout } = await execFileAsync("cat", [
    path.join(host.root, `sys/class/block/${partition}/dev`),
  ]);
  await host.fsUuid(partition, `plain-fs-${disk}`);
  await host.mount(point, "ext4", { devno: stdout.trim(), source: `/dev/${partition}` });
}

describe("what the check reports", () => {
  it("detects dm-crypt under every location, and no swap as swap-off", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.path("/etc/ekklesia/a");
    await host.path("/var/lib/ekklesia/a");
    const report = await host.run(
      ["configuration", "/etc/ekklesia/a"],
      ["data", "/var/lib/ekklesia/a"],
    );
    expect(report.virtualization).toBe("virtualization=none");
    expect(report.container).toBe("container=no");
    expect(location(report, "configuration")).toMatchObject({
      result: "detected",
      detail: "dm-crypt",
    });
    expect(location(report, "data")).toMatchObject({ result: "detected", detail: "dm-crypt" });
    expect(location(report, "swap")).toMatchObject({ result: "detected", detail: "swap-off" });
    expect(location(report, "data").identity).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(location(report, "data").evidence).toContain("dm-crypt");
    expect(report.summary).toBe("detected");
    expect([...report.locations.keys()]).toEqual(["configuration", "data", "swap"]);
  });

  it("reports a local disk with no layer as not encrypted", async () => {
    for (const bus of ["ata", "usb", "sas", "nvme-pcie"] as const) {
      const host = await Host.create();
      const disk = bus === "nvme-pcie" ? "nvme0n1" : "sda";
      await host.disk(disk, bus, { wwid: "eui.0025388a" });
      const partition = await host.partition(disk, 1, "p1");
      const { stdout } = await execFileAsync("cat", [
        path.join(host.root, `sys/class/block/${partition}/dev`),
      ]);
      await host.fsUuid(partition, "fs-1");
      await host.mount("/", "ext4", { devno: stdout.trim(), source: `/dev/${partition}` });
      const report = await host.run(["data", "/"]);
      expect(location(report, "data"), bus).toMatchObject({
        result: "not-encrypted",
        detail: "no-encryption-layer",
      });
      expect(report.summary).toBe("not-encrypted");
    }
  });

  it("never calls a disk not encrypted inside a virtual machine, or on a bus it does not know", async () => {
    const cases = [
      { bus: "ata", vm: true, detail: "virtual-machine" },
      { bus: "virtio", vm: false, detail: "virtual-disk" },
      { bus: "vmbus", vm: false, detail: "virtual-disk" },
      { bus: "iscsi", vm: false, detail: "network-block-device" },
      { bus: "nvme-tcp", vm: false, detail: "network-block-device" },
      { bus: "unknown", vm: false, detail: "unsupported" },
    ] as const;
    for (const { bus, vm, detail } of cases) {
      const host = await Host.create();
      if (vm) host.virtualMachine();
      const disk = bus === "nvme-tcp" ? "nvme0n1" : bus === "virtio" ? "vda" : "sda";
      const devno = await host.disk(disk, bus);
      await host.fsUuid(disk, "fs-1");
      await host.mount("/", "ext4", { devno, source: `/dev/${disk}` });
      const report = await host.run(["data", "/"]);
      expect(report.virtualization).toBe(vm ? "virtualization=vm" : "virtualization=none");
      expect(location(report, "data"), bus).toMatchObject({
        result: "cannot-be-confirmed",
        detail,
      });
    }
  });

  it("detects a visible encryption layer inside a virtual machine", async () => {
    const host = await Host.create();
    host.virtualMachine();
    await host.disk("vda", "virtio");
    const partition = await host.partition("vda", 3, "vda-3");
    const devno = await host.crypt("dm-0", "luks-vm", partition);
    await host.fsUuid("dm-0", "fs-vm");
    await host.mount("/", "xfs", { devno, source: "/dev/mapper/luks-vm" });
    const report = await host.run(["data", "/"]);
    expect(location(report, "data")).toMatchObject({ result: "detected", detail: "dm-crypt" });
  });

  it("reports mixed locations as they are, with the weakest as the summary", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/srv/plain");
    await host.path("/etc/ekklesia/a");
    const report = await host.run(["configuration", "/etc/ekklesia/a"], ["data", "/srv/plain"]);
    expect(location(report, "configuration").result).toBe("detected");
    expect(location(report, "data").result).toBe("not-encrypted");
    expect(report.summary).toBe("not-encrypted");
  });

  it("puts cannot be confirmed between not encrypted and detected in the summary", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.mount("/mnt/share", "nfs4", { source: "nas:/export" });
    await host.path("/etc/ekklesia/a");
    const report = await host.run(["configuration", "/etc/ekklesia/a"], ["data", "/mnt/share"]);
    expect(location(report, "data")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "network-filesystem",
    });
    expect(report.summary).toBe("cannot-be-confirmed");
  });

  it("refuses an unusable location name or a relative path", async () => {
    for (const args of [
      ["--location", "Data", "/x"],
      ["--location", "swap", "/x"],
      ["--location", "data", "relative"],
      ["--location", "data"],
      ["--other"],
    ]) {
      await expect(execFileAsync(bash, [script, ...args]), args.join(" ")).rejects.toMatchObject({
        code: 64,
      });
    }
  });
});

describe("layers, judged all the way down", () => {
  it("detects LVM on LUKS, and LUKS on LVM", async () => {
    for (const order of ["lvm-on-luks", "luks-on-lvm"] as const) {
      const host = await Host.create();
      await host.disk("sda", "ata");
      const partition = await host.partition("sda", 2, "p2");
      let devno: string;
      if (order === "lvm-on-luks") {
        await host.crypt("dm-0", "luks", partition);
        devno = await host.linear("dm-1", "vg-root", "dm-0");
      } else {
        await host.linear("dm-0", "vg-crypt", partition);
        devno = await host.crypt("dm-1", "luks", "dm-0");
      }
      await host.fsUuid("dm-1", "fs");
      await host.mount("/", "ext4", { devno, source: "/dev/dm-1" });
      const report = await host.run(["data", "/"]);
      expect(location(report, "data"), order).toMatchObject({
        result: "detected",
        detail: "dm-crypt",
      });
    }
  });

  it("reads the cipher from the table: a null cipher is not encryption", async () => {
    const host = await Host.create();
    await host.disk("sda", "ata");
    const partition = await host.partition("sda", 2, "p2");
    const devno = await host.dm(
      "dm-0",
      "luks-null",
      `0 2048 crypt cipher_null-ecb - 0 /dev/${partition} 4096\n`,
      [partition],
      "CRYPT-LUKS2-null-luks-null",
    );
    await host.fsUuid("dm-0", "fs");
    await host.mount("/", "ext4", { devno, source: "/dev/mapper/luks-null" });
    const report = await host.run(["data", "/"]);
    expect(location(report, "data")).toMatchObject({ result: "not-encrypted" });
  });

  it("does not call a device-mapper device encrypted without its table", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    host.withoutCommand("dmsetup");
    const report = await host.run(["data", "/"]);
    expect(location(report, "data")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "unreadable",
    });
  });

  it("does not judge a table that mixes encrypted and plain segments, or an unknown target", async () => {
    for (const table of [
      "0 1024 crypt aes-xts-plain64 :64:logon:x 0 /dev/sda2 0\n1024 1024 linear /dev/sda2 4096\n",
      "0 2048 dust /dev/sda2 0 512\n",
    ]) {
      const host = await Host.create();
      await host.disk("sda", "ata");
      const partition = await host.partition("sda", 2, "p2");
      const devno = await host.dm("dm-0", "odd", table, [partition]);
      await host.fsUuid("dm-0", "fs");
      await host.mount("/", "ext4", { devno, source: "/dev/mapper/odd" });
      const report = await host.run(["data", "/"]);
      expect(location(report, "data")).toMatchObject({
        result: "cannot-be-confirmed",
        detail: "unsupported",
      });
    }
  });

  it("needs every RAID member encrypted", async () => {
    const layouts: readonly (readonly ("crypt" | "plain")[])[] = [
      ["crypt", "crypt"],
      ["crypt", "plain"],
    ];
    for (const members of layouts) {
      const host = await Host.create();
      const beneath: string[] = [];
      for (const [index, kind] of members.entries()) {
        const disk = `sd${"ab"[index]}`;
        await host.disk(disk, "ata", { wwid: `naa.${disk}` });
        const partition = await host.partition(disk, 1, `${disk}-1`);
        if (kind === "crypt") {
          await host.crypt(`dm-${index}`, `luks-${index}`, partition);
          beneath.push(`dm-${index}`);
        } else {
          beneath.push(partition);
        }
      }
      const devno = await host.virtual("md0", beneath);
      await host.mdUuid("md0", "a1b2:c3d4");
      await host.fsUuid("md0", "fs-md");
      await host.mount("/", "ext4", { devno, source: "/dev/md0" });
      const report = await host.run(["data", "/"]);
      expect(location(report, "data").result, members.join("+")).toBe(
        members.includes("plain") ? "not-encrypted" : "detected",
      );
    }
  });

  it("needs every device of a multi-device btrfs encrypted", async () => {
    for (const second of ["crypt", "plain"] as const) {
      const host = await Host.create();
      await host.disk("sda", "ata");
      await host.disk("sdb", "ata");
      const first = await host.partition("sda", 1, "a1");
      const other = await host.partition("sdb", 1, "b1");
      await host.crypt("dm-0", "luks-a", first);
      const members = ["dm-0"];
      if (second === "crypt") {
        await host.crypt("dm-1", "luks-b", other);
        members.push("dm-1");
      } else {
        members.push(other);
      }
      await host.btrfs("bbbb-btrfs", members);
      await host.mount("/", "btrfs", { source: "/dev/mapper/luks-a" });
      const report = await host.run(["data", "/"]);
      expect(location(report, "data").result, second).toBe(
        second === "crypt" ? "detected" : "not-encrypted",
      );
    }
  });

  it("judges ZFS by native encryption with its key loaded, else by every pool device", async () => {
    const native = await Host.create();
    native.zfs("tank/ekklesia", "aes-256-gcm", "available").zpool("tank", "1234", ["/dev/sda1"]);
    await native.disk("sda", "ata");
    await native.partition("sda", 1, "a1");
    await native.mount("/", "zfs", { source: "tank/ekklesia" });
    expect(location(await native.run(["data", "/"]), "data")).toMatchObject({
      result: "detected",
      detail: "zfs-native",
    });

    const locked = await Host.create();
    locked.zfs("tank/ekklesia", "aes-256-gcm", "unavailable").zpool("tank", "1234", ["/dev/sda1"]);
    await locked.disk("sda", "ata");
    await locked.partition("sda", 1, "a1");
    await locked.mount("/", "zfs", { source: "tank/ekklesia" });
    expect(location(await locked.run(["data", "/"]), "data").result).toBe("not-encrypted");

    const onLuks = await Host.create();
    onLuks
      .zfs("tank/ekklesia", "off", "-")
      .zpool("tank", "1234", ["/dev/mapper/luks-a", "/dev/mapper/luks-b"]);
    await onLuks.disk("sda", "ata");
    await onLuks.disk("sdb", "ata");
    await onLuks.crypt("dm-0", "luks-a", await onLuks.partition("sda", 1, "a1"));
    await onLuks.crypt("dm-1", "luks-b", await onLuks.partition("sdb", 1, "b1"));
    await onLuks.mount("/", "zfs", { source: "tank/ekklesia" });
    expect(location(await onLuks.run(["data", "/"]), "data")).toMatchObject({
      result: "detected",
      detail: "dm-crypt",
    });

    const unreadable = await Host.create();
    unreadable.zfs("tank/ekklesia", "aes-256-gcm", "available").zpool("tank", "1234", []);
    unreadable.withoutCommand("zpool");
    await unreadable.mount("/", "zfs", { source: "tank/ekklesia" });
    expect(location(await unreadable.run(["data", "/"]), "data")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "unreadable",
    });
  });

  it("never judges btrfs by the devices it happens to find", async () => {
    // Every device the kernel can reach is encrypted, so judged by those alone each would be detected.
    const cases: readonly {
      readonly name: string;
      readonly devinfo: "none" | readonly ("missing" | "present")[];
      readonly result: string;
    }[] = [
      { name: "every device listed", devinfo: ["present", "present"], result: "detected" },
      {
        name: "a device the kernel reports missing",
        devinfo: ["present", "present", "missing"],
        result: "cannot-be-confirmed",
      },
      {
        name: "more devices than the kernel can reach",
        devinfo: ["present", "present", "present"],
        result: "cannot-be-confirmed",
      },
      { name: "a kernel too old to list them", devinfo: "none", result: "cannot-be-confirmed" },
    ];
    for (const { name, devinfo, result } of cases) {
      const host = await Host.create();
      await host.disk("sda", "ata", { wwid: "naa.a" });
      await host.disk("sdb", "ata", { wwid: "naa.b" });
      await host.crypt("dm-0", "luks-a", await host.partition("sda", 1, "a1"));
      await host.crypt("dm-1", "luks-b", await host.partition("sdb", 1, "b1"));
      await host.btrfs("bbbb-btrfs", ["dm-0", "dm-1"], devinfo);
      await host.mount("/", "btrfs", { source: "/dev/mapper/luks-a" });
      const found = location(await host.run(["data", "/"]), "data");
      if (result === "detected") {
        expect(found, name).toMatchObject({ result, detail: "dm-crypt" });
        expect(found.identity, name).toMatch(/^sha256:/u);
      } else {
        expect(found, name).toMatchObject({ result, detail: "unreadable", identity: "unstable" });
      }
    }
  });

  it("never judges a ZFS pool by a device listing that failed or could not be read in full", async () => {
    async function pool(
      devices: readonly string[],
      options: { encryption?: string; fails?: boolean; withoutPoolLine?: boolean } = {},
    ): Promise<Location> {
      const host = await Host.create();
      const encryption = options.encryption ?? "off";
      host
        .zfs("tank/ekklesia", encryption, encryption === "off" ? "-" : "available")
        .zpool("tank", "1234", devices, options);
      await host.disk("sda", "ata", { wwid: "naa.a" });
      await host.disk("sdb", "ata", { wwid: "naa.b" });
      await host.crypt("dm-0", "luks-a", await host.partition("sda", 1, "a1"));
      await host.crypt("dm-1", "luks-b", await host.partition("sdb", 1, "b1"));
      await host.mount("/", "zfs", { source: "tank/ekklesia" });
      return location(await host.run(["data", "/"]), "data");
    }
    const encrypted = ["/dev/mapper/luks-a", "/dev/mapper/luks-b"];
    const whole = await pool(encrypted);
    expect(whole).toMatchObject({ result: "detected", detail: "dm-crypt" });
    expect(whole.identity).toMatch(/^sha256:/u);
    const unreadable = {
      result: "cannot-be-confirmed",
      detail: "unreadable",
      identity: "unstable",
    };
    // zpool printed the encrypted devices it could, then failed.
    expect(await pool(encrypted, { fails: true }), "failed").toMatchObject(unreadable);
    // A device zpool cannot open, which it shows by its GUID.
    expect(await pool([...encrypted, "8392017465522093"]), "by GUID").toMatchObject(unreadable);
    // A listing that is not of the pool asked about.
    expect(await pool(encrypted, { withoutPoolLine: true }), "no pool line").toMatchObject(
      unreadable,
    );
    // Native encryption is still detected; only the identity is unstable without the devices.
    const native = await pool(encrypted, { encryption: "aes-256-gcm" });
    expect(native).toMatchObject({ result: "detected", detail: "zfs-native" });
    expect(native.identity).toMatch(/^sha256:/u);
    expect(await pool(encrypted, { encryption: "aes-256-gcm", fails: true })).toMatchObject({
      result: "detected",
      detail: "zfs-native",
      identity: "unstable",
    });
  });

  it("judges every device a ZFS pool stores on: log and cache devices, and files", async () => {
    async function pool(devices: readonly string[]): Promise<Location> {
      const host = await Host.create();
      await encryptedRoot(host);
      await plainDisk(host, "/srv/plain");
      await host.touch("/var/pool/a.img");
      await host.touch("/var/pool/b.img");
      await host.touch("/srv/plain/c.img");
      host.zfs("tank/ekklesia", "off", "-").zpool("tank", "1234", devices);
      await host.mount("/tank", "zfs", { source: "tank/ekklesia" });
      return location(await host.run(["data", "/tank"]), "data");
    }
    expect(await pool(["/var/pool/a.img", "/var/pool/b.img"])).toMatchObject({
      result: "detected",
      detail: "dm-crypt",
    });
    expect((await pool(["/var/pool/a.img", "/srv/plain/c.img"])).result).toBe("not-encrypted");
    for (const group of ["logs", "cache", "special"]) {
      const found = await pool(["/var/pool/a.img", "/var/pool/b.img", group, "/dev/sdb1"]);
      expect(found.result, group).toBe("not-encrypted");
    }
  });

  it("judges a loop device by the file behind it", async () => {
    const host = await Host.create();
    await encryptedRoot(host, { disk: "sda", dm: "dm-0" });
    await plainDisk(host, "/srv/plain");
    await host.touch("/var/images/enc.img");
    await host.touch("/srv/plain/plain.img");
    const onEncrypted = await host.loop("loop0", "/var/images/enc.img");
    const onPlain = await host.loop("loop1", "/srv/plain/plain.img", 1048576);
    await host.loop("loop2", "/var/images/gone.img (deleted)");
    await host.fsUuid("loop0", "loop-fs-0");
    await host.fsUuid("loop1", "loop-fs-1");
    await host.mount("/mnt/enc", "ext4", { devno: onEncrypted, source: "/dev/loop0" });
    await host.mount("/mnt/plain", "ext4", { devno: onPlain, source: "/dev/loop1" });
    await host.mount("/mnt/gone", "ext4", {
      devno: (
        await execFileAsync("cat", [path.join(host.root, "sys/class/block/loop2/dev")])
      ).stdout.trim(),
      source: "/dev/loop2",
    });
    const report = await host.run(["a", "/mnt/enc"], ["b", "/mnt/plain"], ["c", "/mnt/gone"]);
    expect(location(report, "a")).toMatchObject({ result: "detected", detail: "dm-crypt" });
    expect(location(report, "b").result).toBe("not-encrypted");
    expect(location(report, "c")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "unsupported",
    });
  });

  it("treats memory as memory, and a network filesystem as unconfirmable", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.mount("/run/x", "tmpfs", { source: "tmpfs" });
    await host.mount("/mnt/smb", "cifs", { source: "//nas/share" });
    await host.mount("/mnt/fuse", "fuse.unknownfs", { source: "thing" });
    const report = await host.run(["a", "/run/x"], ["b", "/mnt/smb"], ["c", "/mnt/fuse"]);
    expect(location(report, "a")).toMatchObject({ result: "detected", detail: "memory-only" });
    expect(location(report, "b")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "network-filesystem",
    });
    expect(location(report, "c")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "unsupported",
    });
  });
});

describe("locations: never inferred from a parent", () => {
  it("judges every filesystem mounted beneath a location, not only the one it starts on", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/var/lib/ekklesia/a/modules");
    await host.path("/var/lib/ekklesia/a/audit");
    const report = await host.run(
      ["data", "/var/lib/ekklesia/a"],
      ["audit", "/var/lib/ekklesia/a/audit"],
    );
    expect(location(report, "data").result).toBe("not-encrypted");
    expect(location(report, "data").evidence).toContain("mounted at /var/lib/ekklesia/a/modules");
    // The sibling on the encrypted root is judged by what it is actually on.
    expect(location(report, "audit").result).toBe("detected");
  });

  it("judges a child mount by itself, not by its parent", async () => {
    const host = await Host.create();
    await plainDisk(host, "/");
    await host.disk("sdc", "ata");
    const devno = await host.crypt("dm-0", "luks-data", await host.partition("sdc", 1, "c1"));
    await host.fsUuid("dm-0", "data-fs");
    await host.mount("/var/lib/ekklesia", "ext4", { devno, source: "/dev/mapper/luks-data" });
    await host.path("/var/lib/ekklesia/a");
    await host.path("/etc/ekklesia/a");
    const report = await host.run(
      ["data", "/var/lib/ekklesia/a"],
      ["configuration", "/etc/ekklesia/a"],
    );
    expect(location(report, "data").result).toBe("detected");
    expect(location(report, "configuration").result).toBe("not-encrypted");
  });

  it("follows a bind mount to the filesystem it shows", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/srv/plain");
    const plainDevno = (
      await execFileAsync("cat", [path.join(host.root, "sys/class/block/sdb1/dev")])
    ).stdout.trim();
    const rootDevno = (
      await execFileAsync("cat", [path.join(host.root, "sys/class/block/dm-0/dev")])
    ).stdout.trim();
    await host.mount("/etc/ekklesia/a", "ext4", { devno: plainDevno, source: "/dev/sdb1" });
    await host.mount("/var/lib/ekklesia/a", "ext4", {
      devno: rootDevno,
      source: "/dev/mapper/luks-root",
    });
    const report = await host.run(
      ["configuration", "/etc/ekklesia/a"],
      ["data", "/var/lib/ekklesia/a"],
    );
    expect(location(report, "configuration").result).toBe("not-encrypted");
    expect(location(report, "data").result).toBe("detected");
  });

  it("judges the mount on top, and ignores mounts hidden beneath it", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/mnt/x");
    // A plain mount inside /mnt/x, then an encrypted one mounted over /mnt/x itself.
    await host.mount("/mnt/x/inner", "ext4", {
      devno: (
        await execFileAsync("cat", [path.join(host.root, "sys/class/block/sdb1/dev")])
      ).stdout.trim(),
      parent: 21,
      source: "/dev/sdb1",
    });
    await host.mount("/mnt/x", "ext4", {
      devno: (
        await execFileAsync("cat", [path.join(host.root, "sys/class/block/dm-0/dev")])
      ).stdout.trim(),
      parent: 21,
      source: "/dev/mapper/luks-root",
    });
    const report = await host.run(["data", "/mnt/x"]);
    expect(location(report, "data").result).toBe("detected");
  });

  it("resolves symlinks to where the data really is", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/srv/plain");
    await host.path("/etc/ekklesia");
    await host.symlinkTo("/etc/ekklesia/a", "/srv/plain/ekklesia-a");
    const report = await host.run(["configuration", "/etc/ekklesia/a"]);
    expect(location(report, "configuration").result).toBe("not-encrypted");
  });

  it("judges an overlay by every directory it stores in", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/srv/plain");
    await host.path("/var/lib/docker/overlay2/l/abc");
    await host.path("/srv/plain/upper");
    await host.path("/srv/plain/work");
    await host.mount("/var/lib/docker/overlay2/c1/merged", "overlay", {
      options:
        "lowerdir=/var/lib/docker/overlay2/l/abc,upperdir=/srv/plain/upper,workdir=/srv/plain/work",
      source: "overlay",
    });
    await host.mount("/var/lib/docker/netns", "nsfs", { source: "nsfs" });
    const report = await host.run(["docker", "/var/lib/docker"]);
    expect(location(report, "docker").result).toBe("not-encrypted");
  });

  it("ignores pseudo filesystems beneath a location", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.mount("/var/lib/docker/netns", "nsfs", { source: "nsfs" });
    await host.mount("/var/lib/docker/containers/c1/mounts/shm", "tmpfs", { source: "shm" });
    const report = await host.run(["docker", "/var/lib/docker"]);
    expect(location(report, "docker")).toMatchObject({ result: "detected", detail: "several" });
  });

  it("judges each of a location's paths, and reports the weakest", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/srv/volumes");
    await host.path("/var/lib/docker");
    await host.path("/srv/volumes/postgres-data/_data");
    const report = await host.run(
      ["docker", "/var/lib/docker"],
      ["docker", "/srv/volumes/postgres-data/_data"],
    );
    expect([...report.locations.keys()]).toEqual(["docker", "swap"]);
    expect(location(report, "docker").result).toBe("not-encrypted");
  });

  it("reports a missing path, and paths with spaces, without breaking a line", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await plainDisk(host, "/srv/a b\nc");
    const report = await host.run(["a", "/does/not/exist"], ["b", "/srv/a b\nc"]);
    expect(location(report, "a")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "missing",
    });
    expect(location(report, "b").result).toBe("not-encrypted");
    for (const line of report.lines) {
      const control = [...line].filter((character) => character < " " && character !== "\t");
      expect(control, line).toEqual([]);
    }
  });
});

describe("swap", () => {
  it("is judged device by device, weakest first", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.disk("sdb", "ata");
    const plain = await host.partition("sdb", 2, "b2");
    await host.crypt(
      "dm-1",
      "cryptswap",
      await host.partition("sdb", 3, "b3"),
      "CRYPT-PLAIN-cryptswap",
    );
    await host.zram("zram0");
    await host.touch("/swapfile");
    host
      .swap("/dev/mapper/cryptswap", "partition")
      .swap("/dev/zram0", "partition")
      .swap("/swapfile", "file");
    expect(location(await host.run(), "swap")).toMatchObject({
      result: "detected",
      detail: "several",
    });
    host.swap(`/dev/${plain}`, "partition");
    expect(location(await host.run(), "swap").result).toBe("not-encrypted");
  });

  it("judges zram by its backing device when it writes back", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.disk("sdb", "ata");
    const plain = await host.partition("sdb", 1, "b1");
    await host.zram("zram0", `/dev/${plain}`);
    host.swap("/dev/zram0", "partition");
    expect(location(await host.run(), "swap").result).toBe("not-encrypted");
  });
});

describe("what the host is", () => {
  it("reports every location unconfirmable inside a container", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.containerMarker();
    const report = await host.run(["data", "/"]);
    expect(report.container).toBe("container=yes");
    for (const id of ["data", "swap"]) {
      expect(location(report, id)).toMatchObject({
        result: "cannot-be-confirmed",
        detail: "inside-container",
      });
    }
  });

  it("reports every location unreadable when the mounts cannot be read", async () => {
    const host = await Host.create();
    await host.path("/var/lib/ekklesia");
    await host.withoutMountinfo();
    const report = await host.run(["data", "/var/lib/ekklesia"]);
    expect(location(report, "data")).toMatchObject({
      result: "cannot-be-confirmed",
      detail: "unreadable",
    });
  });

  it("recognises a hypervisor from the firmware's vendor too", async () => {
    const host = await Host.create();
    await host.disk("sda", "ata");
    await host.fsUuid("sda", "fs");
    await host.mount("/", "ext4", {
      devno: (
        await execFileAsync("cat", [path.join(host.root, "sys/class/block/sda/dev")])
      ).stdout.trim(),
      source: "/dev/sda",
    });
    await mkdir(path.join(host.root, "sys/class/dmi/id"), { recursive: true });
    await writeFile(path.join(host.root, "sys/class/dmi/id/sys_vendor"), "QEMU\n");
    const report = await host.run(["data", "/"]);
    expect(report.virtualization).toBe("virtualization=vm");
    expect(location(report, "data").detail).toBe("virtual-machine");
  });
});

describe("a location's identity", () => {
  /** The same storage, under the kernel names and mount order the caller picks. */
  async function topology(options: {
    disk: string;
    dm: string;
    reorder?: boolean;
    fsUuid?: string;
    luksUuid?: string;
    extraMount?: boolean;
  }): Promise<Report> {
    const host = await Host.create();
    await host.disk(options.disk, "ata", { wwid: "naa.5000c500a1b2c3d4" });
    const partition = await host.partition(options.disk, 2, "6f1c-02");
    const devno = await host.crypt(
      options.dm,
      "luks-root",
      partition,
      `CRYPT-LUKS2-${options.luksUuid ?? "0a1b"}-luks-root`,
    );
    await host.fsUuid(options.dm, options.fsUuid ?? "11111111-root");
    const rootId = await host.mount("/", "ext4", { devno, source: "/dev/mapper/luks-root" });
    const tmpfs = () =>
      host.mount("/var/lib/ekklesia/a/tmp", "tmpfs", { parent: rootId, source: "tmpfs" });
    const nested = () =>
      host.mount("/var/lib/ekklesia/a/run", "tmpfs", { parent: rootId, source: "tmpfs" });
    if (options.reorder) {
      await nested();
      await tmpfs();
    } else {
      await tmpfs();
      await nested();
    }
    if (options.extraMount)
      await host.mount("/var/lib/ekklesia/a/more", "tmpfs", { source: "tmpfs" });
    return host.run(["data", "/var/lib/ekklesia/a"]);
  }

  it("does not change with kernel device names or the order mounts are listed in", async () => {
    const first = location(await topology({ disk: "sda", dm: "dm-0" }), "data").identity;
    const renamed = location(
      await topology({ disk: "sdc", dm: "dm-4", reorder: true }),
      "data",
    ).identity;
    expect(first).toMatch(/^sha256:/u);
    expect(renamed).toBe(first);
  });

  it("changes when the storage changes materially", async () => {
    const first = location(await topology({ disk: "sda", dm: "dm-0" }), "data").identity;
    for (const change of [
      { fsUuid: "22222222-root" },
      { luksUuid: "ffff" },
      { extraMount: true },
    ]) {
      const changed = location(
        await topology({ disk: "sda", dm: "dm-0", ...change }),
        "data",
      ).identity;
      expect(changed, JSON.stringify(change)).not.toBe(first);
    }
  });

  it("is unstable when a filesystem has no UUID to bind to", async () => {
    const host = await Host.create();
    await host.disk("sda", "ata", { wwid: "naa.a" });
    const devno = await host.crypt("dm-0", "luks", await host.partition("sda", 1, "a1"));
    await host.mount("/", "ext4", { devno, source: "/dev/mapper/luks" });
    expect(location(await host.run(["data", "/"]), "data")).toMatchObject({
      result: "detected",
      identity: "unstable",
    });
  });

  /** ext4 on a partition of a SATA disk with the identifiers given, on a host with no hypervisor. */
  async function plainRoot(
    disk: { byId?: string; serial?: string; wwid?: string },
    partuuid: string | null = "a1",
  ): Promise<Location> {
    const host = await Host.create();
    await host.disk("sda", "ata", disk);
    const partition = await host.partition("sda", 1, partuuid ?? undefined);
    await host.fsUuid(partition, "fs-a");
    await host.mount("/", "ext4", {
      devno: await devnoOf(host, partition),
      source: `/dev/${partition}`,
    });
    return location(await host.run(["data", "/"]), "data");
  }

  it("binds a disk by its WWID or serial, and is unstable without one, though the disk is judged", async () => {
    const byWwid = await plainRoot({ wwid: "naa.5000c500a1b2c3d4" });
    const bySerial = await plainRoot({ serial: "S3Z9NB0K123456" });
    const otherSerial = await plainRoot({ serial: "S3Z9NB0K654321" });
    for (const found of [byWwid, bySerial, otherSerial]) {
      expect(found).toMatchObject({ result: "not-encrypted", detail: "no-encryption-layer" });
      expect(found.identity).toMatch(/^sha256:/u);
    }
    expect(new Set([byWwid.identity, bySerial.identity, otherSerial.identity]).size).toBe(3);
    // Neither a missing identifier nor a by-id name, which can be only a model, is hashed instead.
    for (const disk of [{}, { byId: "ata-ACME_SSD_1TB" }]) {
      expect(await plainRoot(disk), JSON.stringify(disk)).toMatchObject({
        result: "not-encrypted",
        detail: "no-encryption-layer",
        identity: "unstable",
      });
    }
  });

  it("is unstable when a partition has no PARTUUID: its number is no identifier", async () => {
    expect(await plainRoot({ wwid: "naa.a" }, null)).toMatchObject({
      result: "not-encrypted",
      identity: "unstable",
    });
  });

  it("is unstable when a RAID array has no UUID, and still judges every member", async () => {
    for (const uuid of ["a1b2:c3d4", undefined]) {
      const host = await Host.create();
      const members: string[] = [];
      for (const [index, disk] of ["sda", "sdb"].entries()) {
        await host.disk(disk, "ata", { wwid: `naa.${disk}` });
        await host.crypt(
          `dm-${index}`,
          `luks-${index}`,
          await host.partition(disk, 1, `${disk}-1`),
        );
        members.push(`dm-${index}`);
      }
      const devno = await host.virtual("md0", members);
      if (uuid !== undefined) await host.mdUuid("md0", uuid);
      await host.fsUuid("md0", "fs-md");
      await host.mount("/", "ext4", { devno, source: "/dev/md0" });
      const found = location(await host.run(["data", "/"]), "data");
      expect(found, String(uuid)).toMatchObject({ result: "detected", detail: "dm-crypt" });
      expect(found.identity, String(uuid)).toMatch(
        uuid === undefined ? /^unstable$/u : /^sha256:/u,
      );
    }
  });

  it("still detects dm-crypt on a device-mapper device with no UUID, with an unstable identity", async () => {
    for (const layout of ["crypt", "lvm-on-crypt", "crypt-on-lvm"] as const) {
      const host = await Host.create();
      await host.disk("sda", "ata", { wwid: "naa.a" });
      const partition = await host.partition("sda", 1, "a1");
      let devno: string;
      if (layout === "crypt") devno = await host.crypt("dm-0", "bare", partition, "");
      else if (layout === "lvm-on-crypt") {
        await host.crypt("dm-0", "luks", partition);
        devno = await host.linear("dm-1", "bare", "dm-0", "");
      } else {
        await host.linear("dm-0", "bare", partition, "");
        devno = await host.crypt("dm-1", "luks", "dm-0");
      }
      await host.fsUuid(layout === "crypt" ? "dm-0" : "dm-1", "fs-a");
      await host.mount("/", "ext4", { devno, source: "/dev/mapper/x" });
      expect(location(await host.run(["data", "/"]), "data"), layout).toMatchObject({
        result: "detected",
        detail: "dm-crypt",
        identity: "unstable",
      });
    }
  });

  it("identifies dm-crypt by the storage beneath it too, not only by its own UUID", async () => {
    // A plain mapping's UUID holds only its name, so the disk beneath must decide its identity.
    async function plainMapping(disk: { serial?: string; wwid?: string }): Promise<Location> {
      const host = await Host.create();
      await host.disk("sda", "ata", disk);
      const devno = await host.crypt(
        "dm-0",
        "cryptdata",
        await host.partition("sda", 1, "a1"),
        "CRYPT-PLAIN-cryptdata",
      );
      await host.fsUuid("dm-0", "fs-a");
      await host.mount("/", "ext4", { devno, source: "/dev/mapper/cryptdata" });
      return location(await host.run(["data", "/"]), "data");
    }
    const first = await plainMapping({ wwid: "naa.first" });
    const moved = await plainMapping({ wwid: "naa.second" });
    expect(first.identity).toMatch(/^sha256:/u);
    expect(moved.identity).toMatch(/^sha256:/u);
    expect(moved.identity).not.toBe(first.identity);
    expect(await plainMapping({})).toMatchObject({ result: "detected", identity: "unstable" });
  });

  it("is unstable over a stacked device it reads no identifier for", async () => {
    const host = await Host.create();
    await host.disk("sda", "ata", { wwid: "naa.a" });
    await host.crypt("dm-0", "luks", await host.partition("sda", 1, "a1"));
    const devno = await host.virtual("bcache0", ["dm-0"]);
    await host.fsUuid("bcache0", "fs-a");
    await host.mount("/", "ext4", { devno, source: "/dev/bcache0" });
    expect(location(await host.run(["data", "/"]), "data")).toMatchObject({
      result: "detected",
      identity: "unstable",
    });
  });

  it("never takes a path's own name for a sign of an unstable identity", async () => {
    const host = await Host.create();
    await encryptedRoot(host);
    await host.path("/srv/unstable");
    const found = location(await host.run(["data", "/srv/unstable"]), "data");
    expect(found).toMatchObject({ result: "detected" });
    expect(found.identity).toMatch(/^sha256:/u);
  });
});
